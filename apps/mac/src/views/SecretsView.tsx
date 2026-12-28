import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { Dropdown } from "../components/Dropdown.tsx";
import { Icon } from "../components/icons.tsx";
import { Resizer, savedWidth } from "../components/Resizer.tsx";
import { Button, Empty, ErrorText, Modal, Switch } from "../components/ui.tsx";
import { formatDate, projectColor, relativeTime, secretActionLabel, secretKindLabel, timeAgo } from "../labels.ts";
import { filterSecrets, REVEAL_SECONDS, secretErrorText, SecretsSession, type SecretLogRow, type SecretMeta, type SecretsState } from "../lib/secrets.ts";
import { CLIPBOARD_SECONDS, secretDevice } from "../lib/vaultKey.ts";
import { useClient, useUserId } from "../state/app.tsx";
import { navigate, secretHref } from "../state/route.ts";
import { useWorkspace } from "../state/workspace.tsx";
import { NO_ASSIST, SecretForm, useWhenHidden } from "./SecretForm.tsx";

const WIDTH_KEY = "cortex.secrets.width";
const DEFAULT_WIDTH = 320;
const ALL = "__all__";
const NONE = "__none__";

/** `#/secrets`: a new session per account, so a switch drops the key and everything on screen. */
export function SecretsView({ secretId }: { secretId: string | null }) {
  const userId = useUserId();
  return <Secrets key={userId} userId={userId} secretId={secretId} />;
}

function Secrets({ userId, secretId }: { userId: string; secretId: string | null }) {
  const client = useClient();
  const { projectName } = useWorkspace();
  const session = useMemo(() => new SecretsSession(client, userId, secretDevice), [client, userId]);
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const { secrets, status } = state;
  const [query, setQuery] = useState("");
  const [project, setProject] = useState(ALL);
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState("");
  const [width] = useState(() => savedWidth(WIDTH_KEY, DEFAULT_WIDTH));
  const section = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);

  // Leaving the view, signing out or switching accounts unmounts this and drops the key.
  useEffect(() => {
    void session.load();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") session.hide();
    };
    const refresh = () => void session.refresh();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      session.dispose();
    };
  }, [session]);

  useEffect(() => {
    setAdding(false);
    return () => session.hide();
  }, [session, secretId]);

  const ready = status === "ready";
  const add = useCallback(() => {
    session.hide(); // the form replaces the detail view, so its value must go too
    setMessage("");
    setAdding(true);
  }, [session]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
      if (event.code === "KeyN" && ready) {
        event.preventDefault();
        add();
      } else if (event.code === "KeyF") {
        event.preventDefault();
        search.current?.focus();
        search.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ready, add]);

  const projectKeys = useMemo(() => [...new Set((secrets ?? []).map((s) => s.project_key))].sort((a, b) => projectName(a).localeCompare(projectName(b))), [secrets, projectName]);
  const shown = filterSecrets(secrets ?? [], query, project === ALL ? undefined : project === NONE ? null : project, projectName);
  const secret = secrets?.find((s) => s.id === secretId);

  let pane: ReactNode;
  if (adding && ready) {
    pane = (
      <SecretForm
        session={session}
        secret={null}
        project={project === ALL || project === NONE ? null : project}
        announce={setMessage}
        onClose={(saved) => {
          setAdding(false);
          if (saved) navigate(secretHref(saved.id));
        }}
      />
    );
  } else if (secret) {
    pane = <SecretDetail key={secret.id} session={session} state={state} secret={secret} announce={setMessage} onDeleted={() => search.current?.focus()} />;
  } else if (!ready) {
    pane = (
      <Empty>
        <VaultNotice session={session} state={state} />
      </Empty>
    );
  } else if (secretId && secrets) {
    pane = (
      <Empty>
        <strong className="empty-title">Secret not found</strong>
        It may have been deleted. <a href="#/secrets">All secrets</a>
      </Empty>
    );
  } else {
    pane = (
      <Empty>
        <strong className="empty-title">{secrets?.length === 0 ? "No secrets yet" : "Pick a secret"}</strong>
        Passwords, API keys and .env files, encrypted on this Mac before they’re stored.
        <span className="row secret-empty-action">
          <Button variant="primary" onClick={add}>
            <Icon name="plus" /> New secret
          </Button>
        </span>
      </Empty>
    );
  }

  return (
    <section className="notes" ref={section} style={{ "--list-w": `${width}px` } as CSSProperties}>
      <div className="notes-list">
        <div className="notes-tools">
          <div className="notes-search-row">
            <label className="search">
              <Icon name="search" />
              <input ref={search} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter secrets" aria-label="Filter secrets by name, project or variable" spellCheck={false} autoComplete="off" />
            </label>
            <button type="button" className="btn btn-primary new-note" title={ready ? "New secret (⌘N)" : "Unlock secrets first"} aria-label="New secret" disabled={!ready} onClick={add}>
              <Icon name="plus" />
            </button>
          </div>
        </div>
        <div className="notes-view">
          <Dropdown
            className="select-chip view-chip"
            title="Project"
            value={project}
            options={[{ value: ALL, label: "All projects" }, ...projectKeys.map((key) => ({ value: key ?? NONE, label: projectName(key), dot: projectColor(key) }))]}
            onChange={setProject}
          />
          <span className="grow" />
          {secrets && <span>{shown.length}</span>}
        </div>
        <nav className="note-items" aria-label="Secrets">
          {state.error && secrets && <p className="secret-list-error tone-warning">{state.error}</p>}
          {!secrets && status === "loading" && <p className="muted secret-list-hint">Loading…</p>}
          {secrets && shown.length === 0 && <p className="muted secret-list-hint">{secrets.length === 0 ? "No secrets yet." : "No secret matches."}</p>}
          {shown.map((s) => (
            <SecretItem key={s.id} secret={s} active={!adding && s.id === secretId} projectName={projectName(s.project_key)} onOpen={() => (setAdding(false), setMessage(""))} />
          ))}
        </nav>
      </div>
      <Resizer target={section} storageKey={WIDTH_KEY} fallback={DEFAULT_WIDTH} />
      <div className="notes-editor">
        {pane}
        <p className="secret-status" role="status">
          {message}
        </p>
      </div>
    </section>
  );
}

function SecretItem({ secret, active, projectName, onOpen }: { secret: SecretMeta; active: boolean; projectName: string; onOpen: () => void }) {
  const names = secret.env_names;
  return (
    <a className={`note-item${active ? " active" : ""}`} href={secretHref(secret.id)} aria-current={active ? "true" : undefined} onClick={onOpen}>
      <span className="note-item-head">
        <span className="dot" style={{ background: projectColor(secret.project_key) }} />
        <span className="note-item-title truncate">{secret.name}</span>
        {secret.agent_access && <span className="note-item-draft">agents</span>}
        <span className="note-item-time" title={formatDate(secret.updated_at)}>
          {relativeTime(secret.updated_at)}
        </span>
      </span>
      {secret.description && <span className="note-item-summary">{secret.description}</span>}
      <span className="note-item-meta">
        <span>{secretKindLabel[secret.kind]}</span>
        <span>{projectName}</span>
        {names.length > 0 && (
          <span className="truncate" title={names.join(", ")}>
            {names.slice(0, 2).join(", ")}
            {names.length > 2 && ` +${names.length - 2}`}
          </span>
        )}
      </span>
    </a>
  );
}

/** Why there are no values to see, and what to do about it. */
export function VaultNotice({ session, state }: { session: SecretsSession; state: SecretsState }) {
  const [busy, setBusy] = useState(false);
  const again = (
    <span className="row secret-empty-action">
      <Button
        busy={busy}
        onClick={() => {
          setBusy(true);
          void session.load().finally(() => setBusy(false));
        }}
      >
        Check again
      </Button>
    </span>
  );
  switch (state.status) {
    case "ready":
      return null;
    case "loading":
      return <p className="muted">Opening the vault…</p>;
    case "setup":
      return (
        <div>
          <strong className="empty-title">Secrets aren’t set up yet</strong>
          Run <code>brain secret init</code> in a terminal. It creates the encryption key on this Mac and shows a recovery code once: the only way back to your secrets without this Mac.
          {again}
        </div>
      );
    case "locked":
      return <UnlockForm session={session} />;
    case "wrongKey":
      return (
        <div>
          <strong className="empty-title">This Mac has the key of another vault</strong>
          It was left alone, because it may be the only copy. In Keychain Access, find <code>dev.inm1nd.cortex.vault</code> and keep a copy if you need it. After you remove it, you can unlock with your recovery code.
          {again}
        </div>
      );
    case "unavailable":
      return (
        <div>
          <strong className="empty-title">Can’t open the vault</strong>
          <span role="alert">{state.error}</span>
          {again}
        </div>
      );
  }
}

function UnlockForm({ session }: { session: SecretsSession }) {
  const [code, setCode] = useState("");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useWhenHidden(() => setCode(""));
  return (
    <form
      className="stack secret-unlock"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setError(null);
        // Success replaces this form. A typo keeps the code, so it can be corrected.
        session.unlock(code).catch((e: unknown) => {
          setError(secretErrorText(e));
          setBusy(false);
        });
      }}
    >
      <p>
        <strong className="empty-title">Secrets are locked on this Mac</strong>
        Enter the recovery code from <code>brain secret init</code>. A Mac that is already unlocked shows it with <code>brain secret recovery</code>.
      </p>
      <label className="field">
        <span>Recovery code</span>
        <input className="input mono" type={visible ? "text" : "password"} value={code} onChange={(e) => setCode(e.target.value)} {...NO_ASSIST} />
      </label>
      <label className="check small">
        <input type="checkbox" checked={visible} onChange={(e) => setVisible(e.target.checked)} /> Show the code
      </label>
      <ErrorText>{error}</ErrorText>
      <div className="row">
        <Button type="submit" variant="primary" busy={busy} disabled={!code.trim()}>
          Unlock
        </Button>
        <span className="muted small grow">The key is saved in this Mac’s Keychain, for Cortex and the brain command.</span>
      </div>
    </form>
  );
}

function SecretDetail({ session, state, secret, announce, onDeleted }: { session: SecretsSession; state: SecretsState; secret: SecretMeta; announce: (text: string) => void; onDeleted: () => void }) {
  const { projectName } = useWorkspace();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"allow" | "delete" | null>(null);
  const access = useRef<HTMLDivElement>(null);
  const ready = state.status === "ready";
  const revealed = state.revealed?.id === secret.id ? state.revealed : null;

  const run = async (key: string, action: () => Promise<string>) => {
    if (busy) return; // The buttons stay enabled meanwhile: disabling the one just pressed would drop the focus.
    setBusy(key);
    setError(null);
    announce("");
    try {
      announce(await action());
    } catch (e) {
      setError(secretErrorText(e));
    } finally {
      setBusy(null);
    }
  };
  const closeConfirm = useCallback(() => {
    setConfirm(null);
    access.current?.querySelector<HTMLElement>("[role=switch]")?.focus();
  }, []);
  const setAccess = (on: boolean) =>
    void run("access", async () => {
      await session.setAgentAccess(secret, on);
      return on ? "Agents can use this secret now." : "Agents can’t use this secret any more.";
    });

  if (editing) return <SecretForm session={session} secret={secret} project={null} announce={announce} onClose={() => setEditing(false)} />;

  const value = (variable: string | null) => (
    <ValueRow
      key={variable ?? ""}
      variable={variable}
      text={revealed?.variable === variable ? revealed.text : null}
      onReveal={() =>
        void run("reveal", async () => ((await session.reveal(secret.id, variable)) ? `Shown for ${REVEAL_SECONDS} seconds.` : ""))
      }
      onHide={() => {
        session.hide();
        announce("Hidden.");
      }}
      onCopy={() =>
        void run("copy", async () => {
          await session.copy(secret.id, variable);
          return `Copied. The clipboard is cleared after ${CLIPBOARD_SECONDS} seconds, unless you copy something else.`;
        })
      }
    />
  );

  return (
    <>
      <div className="note-toolbar">
        <span className="note-crumb">
          <span className="dot" style={{ background: projectColor(secret.project_key) }} />
          <span className="truncate">{projectName(secret.project_key)}</span>
        </span>
        <span className="grow" />
        <Button disabled={!ready} onClick={() => (session.hide(), announce(""), setEditing(true))}>
          <Icon name="pen" /> Edit
        </Button>
        <Button variant="danger" busy={busy === "delete"} onClick={() => setConfirm("delete")}>
          <Icon name="trash" /> Delete
        </Button>
      </div>
      <div className="note-doc secret-doc">
        <div>
          <h1 className="secret-title">{secret.name}</h1>
          {secret.description && <p className="muted">{secret.description}</p>}
          <p className="faint small">
            {secretKindLabel[secret.kind]}
            {secret.filename && secret.filename !== secretKindLabel[secret.kind] && ` · ${secret.filename}`} · updated {timeAgo(secret.updated_at)}
          </p>
        </div>
        <ErrorText>{error}</ErrorText>

        <section aria-label="Value">
          <h2 className="secret-heading">{secret.kind === "env" ? "Variables" : "Value"}</h2>
          {ready ? (
            <div className="settings-rows">{secret.kind === "env" ? secret.env_names.map(value) : value(null)}</div>
          ) : (
            <div className="secret-locked">
              <VaultNotice session={session} state={state} />
            </div>
          )}
        </section>

        <section aria-label="Agent access" ref={access}>
          <h2 className="secret-heading">Agents</h2>
          <div className="settings-rows">
            <div className="settings-row">
              <span className="grow">
                Agent access
                <small>
                  {secret.agent_access ? "Coding agents and scripts on your computers can use this secret without asking." : "Coding agents and scripts see the name, not the value. Only you can use it."}
                </small>
              </span>
              <Switch checked={secret.agent_access} label="Agent access" onChange={(on) => (on ? setConfirm("allow") : setAccess(false))} />
            </div>
          </div>
        </section>

        <AccessLog session={session} secret={secret} logged={state.logged} />
      </div>

      {confirm === "allow" && (
        <Modal title={`Let agents use “${secret.name}”?`} onClose={closeConfirm}>
          <div className="stack">
            <p>Every coding agent and script running as you will be able to read this secret and send it anywhere, without asking you first. Each use is written to the access log.</p>
            <div className="row end">
              <Button autoFocus onClick={closeConfirm}>
                Cancel
              </Button>
              <Button variant="danger" onClick={() => (closeConfirm(), setAccess(true))}>
                Allow agents
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {confirm === "delete" && (
        <Modal title="Delete secret?" onClose={() => setConfirm(null)}>
          <div className="stack">
            <p>“{secret.name}” will be deleted for good, on every device. It doesn’t go to Trash.</p>
            <div className="row end">
              <Button autoFocus onClick={() => setConfirm(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setConfirm(null);
                  void run("delete", async () => {
                    await session.remove(secret);
                    navigate("#/secrets");
                    onDeleted();
                    return `Deleted ${secret.name}.`;
                  });
                }}
              >
                Delete
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

/** One value: the whole secret, or one variable of an env secret. Masked unless `text` is given. */
export function ValueRow({ variable, text, onReveal, onHide, onCopy }: { variable: string | null; text: string | null; onReveal: () => void; onHide: () => void; onCopy: () => void }) {
  const what = variable ?? "value";
  return (
    <div className="settings-row secret-row">
      {variable !== null && <code className="secret-name truncate" title={variable}>{variable}</code>}
      {text === null ? (
        <span className="secret-value faint" aria-label="hidden">
          ••••••••••••
        </span>
      ) : (
        <pre className="secret-value">{text || " "}</pre>
      )}
      <span className="secret-buttons">
        {/* The same button either way, so it keeps the focus. */}
        <Button aria-label={`${text === null ? "Reveal" : "Hide"} ${what}`} onClick={text === null ? onReveal : onHide}>
          {text === null ? "Reveal" : "Hide"}
        </Button>
        <Button aria-label={`Copy ${what}`} onClick={onCopy}>
          Copy
        </Button>
      </span>
    </div>
  );
}

function AccessLog({ session, secret, logged }: { session: SecretsSession; secret: SecretMeta; logged: number }) {
  const [rows, setRows] = useState<SecretLogRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const heading = useId();
  useEffect(() => {
    let cancelled = false;
    session.history(secret.id).then(
      (next) => {
        if (cancelled) return;
        setRows(next);
        setError(null);
      },
      (e: unknown) => {
        if (!cancelled) setError(secretErrorText(e));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [session, secret.id, secret.updated_at, logged]);
  return (
    <section aria-labelledby={heading}>
      <h2 className="secret-heading" id={heading}>
        Access log
      </h2>
      <ErrorText>{error}</ErrorText>
      {rows?.length === 0 && <p className="muted small">Nothing yet.</p>}
      {rows && rows.length > 0 && (
        <ul className="secret-log">
          {rows.map((row) => (
            <li key={row.id}>
              <span>{secretActionLabel[row.action]}</span>
              <span className="grow truncate" title={row.client}>
                {row.client === "mac-app" ? "Cortex for Mac" : row.client}
              </span>
              <time dateTime={row.created_at}>{formatDate(row.created_at)}</time>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
