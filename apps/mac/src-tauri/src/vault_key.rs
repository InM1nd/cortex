//! The Cortex Secrets vault key in the macOS Keychain: the same item the `brain` CLI uses, see
//! packages/brain/src/secretStore.ts. Goes through `/usr/bin/security` like the CLI, because that is the program the
//! item's access list trusts: with the Security framework, macOS would ask the user to let Cortex in, and an item
//! made here would do the same to the CLI. The key never appears in arguments, errors or logs.

use std::{
    io::{Read, Write},
    path::{Component, Path},
    process::{Command, Stdio},
    thread::sleep,
    time::{Duration, Instant},
};

use sha2::{Digest, Sha256};

const SECURITY: &str = "/usr/bin/security";
const SERVICE: &str = "dev.inm1nd.cortex.vault";
const KEY_BYTES: usize = 32;
/// errSecItemNotFound, as `security` reports it.
const ITEM_NOT_FOUND: i32 = 44;
/// Long enough to type a password when macOS asks to unlock the login keychain.
const TIMEOUT: Duration = Duration::from_secs(60);

/// Exit code (-1 when killed) and stdout of `security`, given its arguments and stdin.
type Run<'a> = &'a dyn Fn(&[&str], &str) -> Result<(i32, String), String>;

pub fn run_security(args: &[&str], input: &str) -> Result<(i32, String), String> {
    run_program(SECURITY, args, input, TIMEOUT)
}

fn run_program(
    program: &str,
    args: &[&str],
    input: &str,
    timeout: Duration,
) -> Result<(i32, String), String> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        // It can echo the command, and with it the key.
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("macOS Keychain is not available ({})", e.kind()))?;
    // One short line each way fits the pipe buffers, so neither side blocks. The process may exit without reading.
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(input.as_bytes());
    }
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("macOS Keychain did not answer in time".into());
            }
        }
    };
    let mut stdout = String::new();
    if let Some(pipe) = child.stdout.take() {
        pipe.take(4096)
            .read_to_string(&mut stdout)
            .map_err(|e| format!("macOS Keychain gave no readable answer ({})", e.kind()))?;
    }
    Ok((status.code().unwrap_or(-1), stdout))
}

/// `sha256(<config dir> NUL <user id>)`, as the CLI derives it for the default `~/.config/cortex`.
pub fn account(home: &Path, user_id: &str) -> Result<String, String> {
    let is_uuid = user_id.len() == 36
        && user_id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => matches!(b, b'0'..=b'9' | b'a'..=b'f'),
        });
    if !is_uuid {
        return Err("invalid user id".into());
    }
    if !home.is_absolute() || home.components().any(|c| c == Component::ParentDir) {
        return Err("no usable home directory".into());
    }
    // Through `components`, which drops doubled and trailing slashes like Node's `resolve`.
    let dir: std::path::PathBuf = home.join(".config/cortex").components().collect();
    let dir = dir.to_str().ok_or("no usable home directory")?;
    Ok(to_hex(&Sha256::digest(format!("{dir}\0{user_id}"))))
}

/// None when there is no such item; any other trouble is an error, so it never looks like a missing key.
pub fn read(run: Run, account: &str) -> Result<Option<Vec<u8>>, String> {
    let (code, stdout) = run(
        &["find-generic-password", "-s", SERVICE, "-a", account, "-w"],
        "",
    )?;
    match code {
        0 => from_hex(stdout.trim())
            .map(Some)
            .ok_or_else(|| "the vault key in the macOS Keychain is damaged".into()),
        ITEM_NOT_FOUND => Ok(None),
        _ => Err(format!(
            "macOS Keychain refused to read the vault key (exit {code})"
        )),
    }
}

/// Never replaces a stored key: losing the only copy loses the secrets.
pub fn create(run: Run, account: &str, key: &[u8]) -> Result<(), String> {
    if key.len() != KEY_BYTES {
        return Err("invalid vault key".into());
    }
    match read(run, account)? {
        Some(stored) if stored == key => return Ok(()),
        Some(_) => return Err("this Mac already holds a different vault key".into()),
        None => {}
    }
    // Over stdin, never in the arguments. Without -U, `security` refuses to replace an item made meanwhile.
    let line = format!(
        "add-generic-password -s {SERVICE} -a {account} -w {}\n",
        to_hex(key)
    );
    let (code, _) = run(&["-i"], &line)?;
    // `security -i` can report success for a failed command, so the read-back decides.
    if code != 0 || read(run, account)?.as_deref() != Some(key) {
        return Err(format!(
            "macOS Keychain did not save the vault key (exit {code})"
        ));
    }
    Ok(())
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn from_hex(text: &str) -> Option<Vec<u8>> {
    if text.len() != KEY_BYTES * 2 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    const USER: &str = "00000000-0000-4000-8000-00000000a11c";
    const ACCOUNT: &str = "30fa41045cdf7fbb24d47438793405d1751beb65276cecd9e651d767b3a0410d";
    const KEY: [u8; KEY_BYTES] = [0xfb; KEY_BYTES];

    /// One Keychain item, and every call made to it.
    #[derive(Default)]
    struct Fake {
        item: RefCell<Option<String>>,
        calls: RefCell<Vec<(String, String)>>,
        fail_with: Option<i32>,
        drop_writes: bool,
    }

    impl Fake {
        fn run(&self, args: &[&str], input: &str) -> Result<(i32, String), String> {
            self.calls
                .borrow_mut()
                .push((args.join(" "), input.to_string()));
            if let Some(code) = self.fail_with {
                return Ok((code, String::new()));
            }
            if args == ["-i"] {
                if !self.drop_writes && self.item.borrow().is_none() {
                    *self.item.borrow_mut() = input.trim().rsplit(' ').next().map(String::from);
                }
                return Ok((0, String::new()));
            }
            Ok(match &*self.item.borrow() {
                Some(hex) => (0, format!("{hex}\n")),
                None => (ITEM_NOT_FOUND, String::new()),
            })
        }
    }

    #[test]
    fn account_matches_the_cli() {
        // The same vector is in packages/brain/src/secretStore.test.ts.
        for home in ["/Users/example", "/Users/example/", "/Users//example"] {
            assert_eq!(account(Path::new(home), USER).unwrap(), ACCOUNT, "{home}");
        }
    }

    #[test]
    fn account_refuses_bad_input() {
        let home = Path::new("/Users/example");
        for id in [
            "",
            "user-1",
            "00000000-0000-4000-8000-00000000A11C",
            "00000000-0000-4000-8000-00000000a11c -w",
            "0000000000004000-8000-00000000a11c-00",
            "00000000-0000-4000-8000-00000000a1\n1",
        ] {
            assert!(account(home, id).is_err(), "{id:?}");
        }
        for home in ["", "Users/example", "/Users/example/.."] {
            assert!(account(Path::new(home), USER).is_err(), "{home:?}");
        }
    }

    #[test]
    fn creates_reads_and_never_replaces() {
        let fake = Fake::default();
        let run = |args: &[&str], input: &str| fake.run(args, input);
        assert_eq!(read(&run, ACCOUNT), Ok(None));
        create(&run, ACCOUNT, &KEY).unwrap();
        assert_eq!(read(&run, ACCOUNT), Ok(Some(KEY.to_vec())));
        // Storing the same key again is fine, another one is not.
        create(&run, ACCOUNT, &KEY).unwrap();
        assert!(create(&run, ACCOUNT, &[1; KEY_BYTES])
            .unwrap_err()
            .contains("different"));
        assert_eq!(read(&run, ACCOUNT), Ok(Some(KEY.to_vec())));
        assert!(create(&run, ACCOUNT, &[1; 31]).is_err());
    }

    #[test]
    fn builds_the_cli_commands_with_the_key_on_stdin_only() {
        let fake = Fake::default();
        let run = |args: &[&str], input: &str| fake.run(args, input);
        create(&run, ACCOUNT, &KEY).unwrap();
        let find = format!("find-generic-password -s dev.inm1nd.cortex.vault -a {ACCOUNT} -w");
        let add = format!(
            "add-generic-password -s dev.inm1nd.cortex.vault -a {ACCOUNT} -w {}\n",
            "fb".repeat(32)
        );
        assert_eq!(
            *fake.calls.borrow(),
            [
                (find.clone(), String::new()),
                ("-i".to_string(), add),
                (find, String::new())
            ]
        );
    }

    #[test]
    fn a_failure_is_not_a_missing_key_and_does_not_show_it() {
        for code in [-1, 36, 51, 128] {
            let fake = Fake {
                fail_with: Some(code),
                ..Fake::default()
            };
            let run = |args: &[&str], input: &str| fake.run(args, input);
            assert!(read(&run, ACCOUNT)
                .unwrap_err()
                .contains(&format!("exit {code}")));
            assert!(create(&run, ACCOUNT, &KEY).is_err());
            assert_eq!(
                fake.calls.borrow().len(),
                2,
                "nothing is written after a failed read"
            );
        }
        let dropped = Fake {
            drop_writes: true,
            ..Fake::default()
        };
        let error = create(&|args, input| dropped.run(args, input), ACCOUNT, &KEY).unwrap_err();
        assert!(error.contains("did not save") && !error.contains("fbfb"));
    }

    #[test]
    fn rejects_a_damaged_item_without_quoting_it() {
        for stored in ["", "abc", &"zz".repeat(32), &"fb".repeat(33)] {
            let error = read(&|_, _| Ok((0, format!("{stored}\n"))), ACCOUNT).unwrap_err();
            assert!(error.ends_with("is damaged"), "{error}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn runs_a_program_with_input_exit_code_and_timeout() {
        let sh = |script: &str, input: &str, ms: u64| {
            run_program("/bin/sh", &["-c", script], input, Duration::from_millis(ms))
        };
        assert_eq!(
            sh("cat; echo no >&2; exit 44", "line\n", 5000),
            Ok((44, "line\n".into()))
        );
        // Ignoring the input is not an error.
        assert_eq!(sh("exit 0", "line\n", 5000), Ok((0, String::new())));
        let started = Instant::now();
        assert!(sh("exec sleep 30", "", 100).unwrap_err().contains("time"));
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(run_program("/nonexistent/security", &[], "", TIMEOUT)
            .unwrap_err()
            .contains("not available"));
    }
}
