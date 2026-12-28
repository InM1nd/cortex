import { parseArgs } from "node:util";
import { decodeSecretText, MAX_SECRET_BYTES, SecretError, SecretKindSchema, trimFinalNewline } from "@cortex/core";
import type { prompt } from "./prompt.ts";
import { readSecretFile, writeSecret, type SecretFile } from "./secretFiles.ts";
import { collectEnv, runWithSecrets, type RunStreams } from "./secretRun.ts";
import {
  clientLabel,
  formatSecret,
  initVault,
  needsPerson,
  openSecret,
  removeSecret,
  savedLine,
  saveSecret,
  setAgentAccess,
  showRecoveryCode,
  unlockVault,
  writtenLine,
  type SecretContext,
} from "./secrets.ts";
import type { VaultKeyStore } from "./secretStore.ts";
import type { BrainStore } from "./store.ts";
import { secretProject } from "./tools.ts";

export const SECRET_HELP = `brain secret — passwords, API keys and .env files, encrypted on this device

Setup (interactive terminal only):
  brain secret init                create the vault; shows the recovery code once: keep it off this computer
  brain secret unlock              use the vault on another device, with the recovery code
  brain secret recovery            show the recovery code again

Use:
  brain secret list [--project <key>]
  brain secret set <name> [--file <path>] [--kind value|env|file] [--description <text>] [--project <key>]
                                   value from a hidden prompt, stdin or a file; never from the command line
  brain secret run <env-secret>... VAR=<value-secret>... -- <command> [args...]
                                   run a command with secrets in its environment; captured output is masked
  brain secret write <name> --to <path> [--force]
                                   0600 file; refused inside a git repository unless the path is ignored
  brain secret show <name>         print the value; interactive terminal only. To change it: brain secret set <name>
  brain secret log [<name>] [--limit <n>]

Control (allow and rm: interactive terminal only):
  brain secret allow <name>        let agents and scripts use the secret; off for every new secret
  brain secret deny <name>
  brain secret rm <name>

Losing every unlocked device and the recovery code makes the secrets unrecoverable. Never put a secret into a
note or a capture: those are sent to an LLM, indexed for search and mirrored to disk in plain text.
`;

export interface SecretIO {
  store: () => Promise<BrainStore>;
  keys: (userId: string) => VaultKeyStore;
  interactive: boolean;
  cwd: string;
  prompt: typeof prompt;
  stdin: AsyncIterable<Buffer | string> & { isTTY?: boolean };
  print: (line: string) => void;
  streams: RunStreams;
}

const usage = (text: string) => new SecretError(`usage: brain secret ${text}`);

async function readStdin(stdin: SecretIO["stdin"]): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stdin) {
    chunks.push(Buffer.from(chunk));
    size += chunks.at(-1)?.length ?? 0;
    if (size > MAX_SECRET_BYTES) throw new SecretError(`stdin is larger than ${MAX_SECRET_BYTES / 1024} KB`);
  }
  return Buffer.concat(chunks);
}

async function readValue(io: SecretIO, file: string | undefined): Promise<Pick<SecretFile, "data"> & Partial<SecretFile>> {
  if (file !== undefined) return readSecretFile(io.cwd, file);
  if (!io.stdin.isTTY) return { data: await readStdin(io.stdin) };
  if (!io.interactive) throw new SecretError("pass --file <path>, or pipe the value through stdin");
  return { data: Buffer.from(await io.prompt("Value (hidden): ", true)) };
}

/** Returns the exit code, or the signal that ended the command of `run`. */
export async function secretCommand(argv: readonly string[], io: SecretIO): Promise<number | NodeJS.Signals> {
  const [command, ...args] = argv;
  const context = async (): Promise<SecretContext & { store: BrainStore }> => {
    const store = await io.store();
    const client = clientLabel(io.interactive ? "cli" : "cli-noninteractive");
    return { store, keys: io.keys(store.userId), interactive: io.interactive, client };
  };
  const confirm = async (question: string, name: string) => {
    if ((await io.prompt(`${question} Type ${name} to confirm: `)) !== name) throw new SecretError("cancelled, nothing was changed");
  };
  const onlyName = (): string => {
    const [name, ...rest] = args;
    if (name === undefined || name.startsWith("-") || rest.length > 0) throw usage(`${command} <name>`);
    return name;
  };
  const recovery = (code: string) =>
    io.print(
      `\nRecovery code:\n\n  ${code}\n\nWrite it down or put it in a password manager, not on this computer. It opens every secret,` +
        "\nand without it and without an unlocked device they are lost for good.",
    );

  switch (command) {
    case "init":
      if (!io.interactive) throw needsPerson("init");
      recovery(await initVault(await context()));
      return 0;
    case "recovery":
      if (!io.interactive) throw needsPerson("recovery");
      recovery(await showRecoveryCode(await context()));
      return 0;
    case "unlock": {
      if (!io.interactive) throw needsPerson("unlock");
      const unlocked = await unlockVault(await context(), () => io.prompt("Recovery code (hidden): ", true));
      io.print(unlocked ? "secrets are unlocked on this device" : "this device was already unlocked");
      return 0;
    }
    case "list": {
      const { values } = parseArgs({ args, options: { project: { type: "string" } } });
      const secrets = await (await io.store()).listSecrets(values.project);
      io.print(secrets.length === 0 ? "no secrets" : secrets.map(formatSecret).join("\n"));
      return 0;
    }
    case "set": {
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
          file: { type: "string" },
          kind: { type: "string" },
          description: { type: "string" },
          project: { type: "string" },
        },
      });
      const [name, ...rest] = positionals;
      if (rest.length > 0) {
        throw new SecretError("a value on the command line ends up in the shell history and `ps`: use the prompt, stdin or --file, and replace the value you just typed");
      }
      if (name === undefined) throw usage("set <name> [--file <path>] [--kind value|env|file]");
      const kindFlag = SecretKindSchema.optional().safeParse(values.kind);
      if (!kindFlag.success) throw new SecretError("--kind is value, env or file");
      const input = await readValue(io, values.file);
      const kind = kindFlag.data ?? input.kind ?? "value";
      const ctx = await context();
      const saved = await saveSecret(
        ctx,
        {
          name,
          kind,
          data: kind === "value" ? trimFinalNewline(input.data) : input.data,
          description: values.description?.trim(),
          projectKey: secretProject(ctx.store, io, values.project),
          filename: input.filename,
        },
        () => confirm(`"${name}" exists and its value will be replaced.`, name),
      );
      io.print(savedLine(name, saved));
      if (input.path) io.print(`the plaintext file still exists: ${input.path}`);
      return 0;
    }
    case "run": {
      const split = args.indexOf("--");
      const specs = args.slice(0, split);
      const toRun = args.slice(split + 1);
      if (split < 1 || toRun.length === 0 || specs.some((spec) => spec.startsWith("-"))) {
        throw usage("run <env-secret>... VAR=<value-secret>... -- <command> [args...]");
      }
      return runWithSecrets(toRun, await collectEnv(await context(), specs), io.interactive, io.streams);
    }
    case "write": {
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: { to: { type: "string" }, force: { type: "boolean", default: false } },
      });
      const [name, ...rest] = positionals;
      if (name === undefined || rest.length > 0 || !values.to) throw usage("write <name> --to <path> [--force]");
      const { path, meta } = await writeSecret(await context(), name, { cwd: io.cwd, path: values.to, overwrite: values.force });
      io.print(writtenLine(path, meta));
      return 0;
    }
    case "show": {
      const name = onlyName();
      if (!io.interactive) throw needsPerson("show");
      io.print(decodeSecretText((await openSecret(await context(), name, "show")).data));
      return 0;
    }
    case "log": {
      const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { limit: { type: "string", default: "50" } } });
      const limit = Number(values.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new SecretError("--limit is a number from 1 to 1000");
      const rows = await (await io.store()).listSecretLog(limit, positionals[0]);
      io.print(rows.length === 0 ? "no log entries" : rows.map((r) => `${r.created_at} · ${r.action} · ${r.secret_name} · ${r.client}`).join("\n"));
      return 0;
    }
    case "allow": {
      const name = onlyName();
      await setAgentAccess(await context(), name, true, async (secret) => {
        io.print(formatSecret(secret));
        await confirm("Agents and scripts running as you will be able to use it without asking.", name);
      });
      io.print(`agent access to ${name} is on; turn it off with \`brain secret deny ${name}\``);
      return 0;
    }
    case "deny": {
      const name = onlyName();
      await setAgentAccess(await context(), name, false);
      io.print(`agent access to ${name} is off`);
      return 0;
    }
    case "rm": {
      const name = onlyName();
      await removeSecret(await context(), name, () => confirm(`"${name}" will be deleted for good.`, name));
      io.print(`deleted ${name}`);
      return 0;
    }
    case undefined:
    case "help":
    case "--help":
    case "-h":
      io.print(SECRET_HELP);
      return 0;
    default:
      throw new SecretError("unknown command, see `brain secret --help`");
  }
}
