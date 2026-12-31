import {
  KEY_PROVIDERS,
  TriageEffortSchema,
  TriageProviderSchema,
  clearProviderKey,
  fetchProviderKeys,
  providerKeyLabel,
  saveProviderKey,
  type ProviderKeyStatus,
  type ProviderKeys,
  type TablesUpdate,
  type TriageProvider,
} from "@cortex/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ConnectionForm } from "../components/ConnectionForm.tsx";
import { Dropdown } from "../components/Dropdown.tsx";
import { Badge, Button, ErrorText, Switch } from "../components/ui.tsx";
import { MODEL_PRESETS, RETENTION, effortLabel, formatDate, plural, providerLabel, timeAgo } from "../labels.ts";
import { fetchSettings, updateSettings, type SettingsRow } from "../lib/notes.ts";
import { errorMessage } from "../lib/outbox.ts";
import { acceleratorFromEvent, currentShortcut, prettyShortcut, saveShortcut } from "../lib/shortcut.ts";
import { DEFAULT_SHORTCUT, autostart, confirmAction, isTauri, updateGlobalShortcut } from "../lib/tauriBridge.ts";
import { downloadPercent, updater, useUpdater } from "../lib/updater.ts";
import { useApp, useClient } from "../state/app.tsx";
import { Icon } from "../components/icons.tsx";
import {
  ACCENTS,
  noteOpenMode,
  notesDensity,
  resolvedTheme,
  setAccent,
  setTextSize,
  setThemePref,
  setUiStyle,
  useAccent,
  useResolvedTheme,
  useTextSize,
  useThemePref,
  useUiStyle,
  type Accent,
  type TextSize,
  type UiStyle,
} from "../state/uiStyle.ts";

const SECTIONS = [
  { id: "appearance", label: "Appearance", render: () => <AppearanceSection /> },
  { id: "capture", label: "Capture", render: () => <HotkeySection /> },
  { id: "sorting", label: "AI sorting", render: () => <TriageSection /> },
  { id: "api-keys", label: "API keys", render: () => <ApiKeysSection /> },
  { id: "sync", label: "Sync", render: () => <OutboxSection /> },
  { id: "shortcuts", label: "Shortcuts", render: () => <ShortcutsSection /> },
  { id: "about", label: "About", render: () => <UpdateSection /> },
  { id: "account", label: "Account", render: () => <ConnectionSection /> },
] as const;

export function SettingsView() {
  const scroller = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState<string>(SECTIONS[0].id);

  // Highlight the section whose heading is nearest the top of the scroll area.
  const onScroll = () => {
    const host = scroller.current;
    if (!host) return;
    const top = host.getBoundingClientRect().top + 24;
    let active: string = SECTIONS[0].id;
    for (const { id } of SECTIONS) {
      const el = host.querySelector(`#settings-${id}`);
      if (el && el.getBoundingClientRect().top <= top) active = id;
    }
    if (host.scrollTop + host.clientHeight >= host.scrollHeight - 4) active = "account";
    setCurrent(active);
  };

  return (
    <section className="settings">
      <header className="view-head" data-tauri-drag-region>
        <h1>Settings</h1>
      </header>
      <div className="settings-body">
        <nav className="settings-nav" aria-label="Settings sections">
          {SECTIONS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={current === id ? "active" : ""}
              onClick={() => {
                scroller.current?.querySelector(`#settings-${id}`)?.scrollIntoView({ block: "start" });
                setCurrent(id);
              }}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="settings-scroll" ref={scroller} onScroll={onScroll}>
          <div className="settings-col">
            {SECTIONS.map(({ id, render }) => (
              <div key={id} id={`settings-${id}`} className="settings-anchor">
                {render()}
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

const SHORTCUTS: { group: string; keys: [string, string][] }[] = [
  { group: "Anywhere", keys: [["Quick Capture", ""]] },
  {
    group: "App",
    keys: [
      ["Command palette", "⌘K"],
      ["Quick Capture from inside Cortex", "⌘⇧N"],
      ["Review · Notes · Map · Settings · Secrets", "⌘1 – ⌘5"],
      ["Show or hide the sidebar", "⌘\\"],
    ],
  },
  {
    group: "Notes",
    keys: [
      ["New note", "⌘N"],
      ["Search notes", "⌘F"],
      ["Save", "⌘S"],
      ["Link another note", "[["],
    ],
  },
  {
    group: "Secrets",
    keys: [
      ["New secret", "⌘N"],
      ["Filter secrets", "⌘F"],
    ],
  },
  {
    group: "Review",
    keys: [
      ["Next / previous", "J / K"],
      ["Keep", "↵"],
      ["Keep and send to board", "B"],
      ["Edit", "E"],
      ["Dismiss", "⌫"],
    ],
  },
  { group: "Map", keys: [["Find a note, then jump to it", "type, then ↵"], ["Clear selection", "Esc"]] },
];

function ShortcutsSection() {
  const capture = prettyShortcut(currentShortcut());
  return (
    <SettingsGroup title="Keyboard shortcuts">
      {SHORTCUTS.map(({ group, keys }) => (
        <div key={group} className="settings-row shortcut-group">
          <span className="shortcut-group-name">{group}</span>
          <dl className="shortcut-list">
            {keys.map(([label, key]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  <kbd>{key || capture}</kbd>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </SettingsGroup>
  );
}

const TEXT_SIZES: TextSize[] = ["auto", "13", "14", "15", "16", "17"];

const STYLES: { value: UiStyle; name: string; text: string }[] = [
  { value: "console", name: "Console", text: "Dense and keyboard-first. Lists with a detail pane; notes open as Markdown." },
  { value: "desk", name: "Desk", text: "Soft and roomy. Floating cards, pill buttons, more breathing space." },
];

function AppearanceSection() {
  const style = useUiStyle();
  const textSize = useTextSize();
  const openMode = noteOpenMode.use();
  const density = notesDensity.use();
  const themePref = useThemePref();
  const theme = useResolvedTheme();
  const accent = useAccent();
  const skinDefault = style === "desk" ? "graphite" : "vermilion";
  return (
    <SettingsGroup title="Appearance">
      <div className="style-picker" role="radiogroup" aria-label="Interface style">
        {STYLES.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={style === option.value}
            className={`style-option style-${option.value}${style === option.value ? " active" : ""}`}
            onClick={() => setUiStyle(option.value)}
          >
            <span className="style-thumb" aria-hidden>
              <i />
              <i />
              <i />
            </span>
            <b>{option.name}</b>
            <span>{option.text}</span>
          </button>
        ))}
      </div>
      <SettingsRow label="Theme" hint={themePref === "skin" ? `Style default: ${resolvedTheme(style, "skin")}` : themePref === "system" ? `Follows macOS (now ${theme})` : undefined}>
        <div className="segmented">
          {(["skin", "system", "light", "dark"] as const).map((value) => (
            <button key={value} type="button" className={themePref === value ? "active" : ""} onClick={() => setThemePref(value)}>
              {value === "light" && <Icon name="sun" />}
              {value === "dark" && <Icon name="moon" />}
              {value === "skin" ? "Default" : value === "system" ? "System" : value === "light" ? "Light" : "Dark"}
            </button>
          ))}
        </div>
      </SettingsRow>
      <SettingsRow label="Accent" hint="Buttons, selection and focus">
        <div className="swatches" role="radiogroup" aria-label="Accent color">
          {(["skin", ...Object.keys(ACCENTS)] as Accent[]).map((value) => {
            const name = value === "skin" ? skinDefault : value;
            const label = value === "skin" ? `Style default (${ACCENTS[name].label})` : ACCENTS[name].label;
            return (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={accent === value}
                aria-label={label}
                title={label}
                className={`swatch${accent === value ? " on" : ""}${value === "skin" ? " swatch-auto" : ""}`}
                style={value === "skin" ? undefined : { background: ACCENTS[name][theme] }}
                onClick={() => setAccent(value)}
              >
                {value === "skin" ? "A" : null}
              </button>
            );
          })}
        </div>
      </SettingsRow>
      <SettingsRow label="Note text size" hint="Editor and reading view">
        <Dropdown
          value={textSize}
          options={TEXT_SIZES.map((size) => ({ value: size, label: size === "auto" ? `Default (${style === "console" ? 13 : 15} px)` : `${size} px` }))}
          onChange={setTextSize}
        />
      </SettingsRow>
      <SettingsRow label="Open notes in" hint="You can always switch with Edit / Read in the note">
        <div className="segmented">
          {(["auto", "edit", "preview"] as const).map((mode) => (
            <button key={mode} type="button" className={openMode === mode ? "active" : ""} onClick={() => noteOpenMode.set(mode)}>
              {mode === "auto" ? "Default" : mode === "edit" ? "Edit" : "Read"}
            </button>
          ))}
        </div>
      </SettingsRow>
      <SettingsRow label="Note list" hint="Detailed shows the summary, type, project and tags">
        <div className="segmented">
          {(["detailed", "compact"] as const).map((value) => (
            <button key={value} type="button" className={density === value ? "active" : ""} onClick={() => notesDensity.set(value)}>
              {value === "detailed" ? "Detailed" : "Compact"}
            </button>
          ))}
        </div>
      </SettingsRow>
    </SettingsGroup>
  );
}

function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="settings-group">
      <h2>{title}</h2>
      <div className="settings-rows">{children}</div>
    </section>
  );
}

function SettingsRow({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children?: ReactNode }) {
  return (
    <div className="settings-row">
      <div className="grow">
        {label}
        {hint && <small>{hint}</small>}
      </div>
      {children}
    </div>
  );
}

function HotkeySection() {
  const [shortcut, setShortcut] = useState(currentShortcut);
  const [recording, setRecording] = useState(false);
  const [launchAtLogin, setLaunchAtLogin] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    autostart.isEnabled().then(setLaunchAtLogin, () => setLaunchAtLogin(false));
  }, []);

  const apply = async (next: string) => {
    setError(null);
    setSaved(false);
    try {
      await updateGlobalShortcut(next);
      saveShortcut(next);
      setShortcut(next);
      setSaved(true);
    } catch (e) {
      setError(`Couldn't set ${prettyShortcut(next)}: ${errorMessage(e)}`);
    }
  };

  return (
    <SettingsGroup title="Capture">
      <SettingsRow label="Quick Capture shortcut" hint={isTauri() ? "Opens the capture panel from any app" : "Works only in the desktop app"}>
        {saved && <span className="muted small">Saved</span>}
        {shortcut !== DEFAULT_SHORTCUT && (
          <Button variant="ghost" onClick={() => void apply(DEFAULT_SHORTCUT)}>
            Reset
          </Button>
        )}
        <button
          type="button"
          className={`hotkey${recording ? " recording" : ""}`}
          title="Click, then press the new shortcut"
          onClick={() => setRecording(true)}
          onBlur={() => setRecording(false)}
          onKeyDown={(event) => {
            if (!recording) return;
            event.preventDefault();
            if (event.key === "Escape") {
              setRecording(false);
              return;
            }
            const accelerator = acceleratorFromEvent(event.nativeEvent);
            if (accelerator) {
              setRecording(false);
              void apply(accelerator);
            }
          }}
        >
          {recording ? "Press keys…" : prettyShortcut(shortcut)}
        </button>
      </SettingsRow>
      {error && (
        <SettingsRow label={<ErrorText>{error}</ErrorText>} />
      )}
      <SettingsRow label="Open at login">
        <Switch
          checked={launchAtLogin === true}
          disabled={launchAtLogin === null || !isTauri()}
          onChange={(next) =>
            autostart.set(next).then(
              () => setLaunchAtLogin(next),
              (err: unknown) => setError(errorMessage(err)),
            )
          }
        />
      </SettingsRow>
    </SettingsGroup>
  );
}

function TriageSection() {
  const client = useClient();
  const [settings, setSettings] = useState<SettingsRow | null>(null);
  const [customModel, setCustomModel] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchSettings(client).then(
      (row) => {
        setSettings(row);
        if (row && !(MODEL_PRESETS as readonly string[]).includes(row.triage_model)) setCustomModel(row.triage_model);
      },
      (e: unknown) => setError(errorMessage(e)),
    );
  }, [client]);

  const update = async (patch: TablesUpdate<"settings">) => {
    if (!settings) return;
    const previous = settings;
    setSettings({ ...settings, ...patch });
    setError(null);
    try {
      await updateSettings(client, settings.owner_id, patch);
    } catch (e) {
      setSettings(previous);
      setError(errorMessage(e));
    }
  };

  const custom = settings !== null && !(MODEL_PRESETS as readonly string[]).includes(settings.triage_model);
  return (
    <SettingsGroup title="Sorting with AI">
      {!settings ? (
        <SettingsRow label={<span className="muted">{error ?? "Loading…"}</span>} />
      ) : (
        <>
          <SettingsRow label="Provider" hint="Reads each capture and suggests a note">
            <div className="segmented">
              {TriageProviderSchema.options.map((provider) => (
                <button key={provider} type="button" className={settings.triage_provider === provider ? "active" : ""} onClick={() => void update({ triage_provider: provider })}>
                  {providerLabel(provider)}
                </button>
              ))}
            </div>
          </SettingsRow>
          <SettingsRow label="Model">
            <Dropdown
              className="select-chip mono"
              value={custom ? "__custom__" : settings.triage_model}
              options={[...MODEL_PRESETS.map((model) => ({ value: model as string, label: model })), { value: "__custom__", label: custom ? settings.triage_model : "Custom…" }]}
              onChange={(next) => {
                if (next !== "__custom__") void update({ triage_model: next });
                else setCustomModel(settings.triage_model);
              }}
            />
          </SettingsRow>
          <SettingsRow label="Custom model ID" hint="Any model your provider accepts">
            <input className="input mono settings-input" value={customModel} onChange={(e) => setCustomModel(e.target.value)} placeholder="e.g. claude-opus-5-5" spellCheck={false} />
            <Button disabled={!customModel.trim() || customModel.trim() === settings.triage_model} onClick={() => void update({ triage_model: customModel.trim() })}>
              Use
            </Button>
          </SettingsRow>
          <SettingsRow label="Effort" hint="Higher is slower and finds better links">
            <div className="segmented">
              {TriageEffortSchema.options.map((effort) => (
                <button key={effort} type="button" className={settings.triage_effort === effort ? "active" : ""} onClick={() => void update({ triage_effort: effort })}>
                  {effortLabel[effort]}
                </button>
              ))}
            </div>
          </SettingsRow>
          <SettingsRow label="Keep voice recordings" hint="Transcripts are always kept">
            <Dropdown
              value={String(settings.audio_retention_days)}
              options={RETENTION.map((option) => ({ value: String(option.days), label: option.label }))}
              onChange={(next) => void update({ audio_retention_days: Number(next) })}
            />
          </SettingsRow>
          <SettingsRow label="Multiple speakers (meetings, calls)" hint="Label Speaker N in transcripts and include a meeting overview">
            <Switch label="Multiple speakers (meetings, calls)" checked={settings.multi_speaker} onChange={(next) => void update({ multi_speaker: next })} />
          </SettingsRow>
          {error && <SettingsRow label={<ErrorText>{error}</ErrorText>} />}
        </>
      )}
    </SettingsGroup>
  );
}

function ApiKeysSection() {
  const client = useClient();
  const [keys, setKeys] = useState<ProviderKeys | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchProviderKeys(client).then(setKeys, (e: unknown) => setError(errorMessage(e)));
  }, [client]);

  /** True when the server accepted the change. */
  const change = async (request: Promise<ProviderKeys>) => {
    setError(null);
    try {
      setKeys(await request);
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    }
  };

  return (
    <SettingsGroup title="API keys">
      {!keys ? (
        <SettingsRow label={<span className="muted">{error ?? "Loading…"}</span>} />
      ) : (
        <>
          {KEY_PROVIDERS.map((provider) => (
            <ApiKeyRow
              key={provider}
              provider={provider}
              status={keys[provider]}
              onSave={(apiKey) => change(saveProviderKey(client, provider, apiKey))}
              onClear={() => change(clearProviderKey(client, provider))}
            />
          ))}
          <SettingsRow label={<small>Your key is used instead of the server's. It is stored encrypted on your server and can't be read back.</small>} />
          {error && <SettingsRow label={<ErrorText>{error}</ErrorText>} />}
        </>
      )}
    </SettingsGroup>
  );
}

function ApiKeyRow({ provider, status, onSave, onClear }: { provider: TriageProvider; status: ProviderKeyStatus; onSave: (apiKey: string) => Promise<boolean>; onClear: () => Promise<boolean> }) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"save" | "clear" | null>(null);
  const label = providerLabel(provider);

  const run = async (kind: "save" | "clear", action: () => Promise<boolean>) => {
    setBusy(kind);
    if (await action()) setDraft("");
    setBusy(null);
  };
  const canSave = draft.trim() !== "" && busy === null;

  return (
    <SettingsRow label={label}>
      <Badge tone={status.source === "user" ? "success" : "muted"}>{providerKeyLabel(status)}</Badge>
      <input
        className="input mono settings-input"
        type="password"
        aria-label={`${label} API key`}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && canSave && void run("save", () => onSave(draft))}
        placeholder={status.source === "user" ? "Replace key" : "Paste key"}
        autoComplete="off"
        spellCheck={false}
      />
      <Button aria-label={`Save ${label} API key`} busy={busy === "save"} disabled={!canSave} onClick={() => void run("save", () => onSave(draft))}>
        Save
      </Button>
      {status.source === "user" && (
        <Button aria-label={`Clear ${label} API key`} variant="danger" busy={busy === "clear"} disabled={busy !== null} onClick={() => void run("clear", onClear)}>
          Clear
        </Button>
      )}
    </SettingsRow>
  );
}

function OutboxSection() {
  const { outbox: everyone, engine, syncNow, online, access } = useApp();
  // Captures queued by another account on this Mac are neither counted nor shown.
  const outbox = everyone.filter((item) => item.owner_id === access.ownerId);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const failed = outbox.filter((item) => item.state === "failed").length;

  const run = async (label: string, action: () => Promise<string | null>) => {
    setBusy(label);
    try {
      setMessage(await action());
    } catch (e) {
      setMessage(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const pending = outbox.length - failed;
  const headline = failed > 0 ? `${plural(failed, "capture")} failed to upload` : pending > 0 ? `${pending} waiting to upload` : "All captures uploaded";
  return (
    <SettingsGroup title="Sync">
      <SettingsRow label={headline} hint={online ? "Online" : "Offline — captures upload when you're back"}>
        <Button
          busy={busy === "sync"}
          disabled={outbox.length === 0}
          onClick={() =>
            void run("sync", async () => {
              const result = await syncNow();
              if (!result) return null;
              if (result.signedOut) return "No active session — sign in to upload";
              return `Uploaded ${result.synced}${result.interrupted ? " · interrupted (offline?)" : ""}${result.foreign > 0 ? ` · ${result.foreign} from another account` : ""}`;
            })
          }
        >
          Sync now
        </Button>
      </SettingsRow>
      {outbox.slice(0, 5).map((item) => (
        <SettingsRow
          key={item.client_id}
          label={<span className="small">{item.kind === "audio" ? "Voice note" : "Text"} · {formatDate(item.created_at)}{item.attachments.length > 0 && ` · ${plural(item.attachments.length, "file")}`}</span>}
          hint={item.last_error ? `${item.last_error} (${plural(item.attempts, "attempt")})` : undefined}
        />
      ))}
      {failed > 0 && (
        <SettingsRow label="Failed captures" hint="Retry them, or delete them from this Mac">
          <Button busy={busy === "retry"} disabled={!engine || !access.ownerId} onClick={() => void run("retry", async () => (access.ownerId && (await engine?.retryFailed(access.ownerId)), await syncNow(), null))}>
            Retry
          </Button>
          <Button
            variant="danger"
            busy={busy === "discard"}
            disabled={!engine}
            onClick={() =>
              void run("discard", async () => {
                if (!engine || !(await confirmAction(`Delete ${plural(failed, "unsent capture")}? This can't be undone.`, "Delete"))) return null;
                return access.ownerId ? `Deleted ${await engine.discardFailed(access.ownerId)}` : null;
              })
            }
          >
            Delete
          </Button>
        </SettingsRow>
      )}
      {message && <SettingsRow label={<span className="muted small">{message}</span>} />}
    </SettingsGroup>
  );
}

function ConnectionSection() {
  const { config, setConnection, session, signOut } = useApp();
  const [editing, setEditing] = useState(false);
  return (
    <SettingsGroup title="Account">
      <SettingsRow label={session?.user.email ?? "Signed in"} hint={config ? config.url.replace(/^https?:\/\//, "") : undefined}>
        <Button variant="ghost" onClick={() => setEditing(!editing)}>
          {editing ? "Close" : "Change server"}
        </Button>
        <Button
          variant="danger"
          onClick={() =>
            void confirmAction("Sign out? Quick Capture won't work until you sign in again.", "Sign Out").then((ok) => {
              if (ok) void signOut();
            })
          }
        >
          Sign Out
        </Button>
      </SettingsRow>
      {editing && (
        <div className="settings-row settings-form">
          <ConnectionForm initial={config} onSave={setConnection} />
        </div>
      )}
    </SettingsGroup>
  );
}

function UpdateSection() {
  const state = useUpdater();
  const percent = downloadPercent(state);
  const label =
    state.status === "unsupported"
      ? "Updates are available only in the packaged app"
      : state.status === "up-to-date"
        ? `Cortex ${state.currentVersion} — you're up to date`
        : state.status === "available"
          ? `Cortex ${state.version} is available`
          : state.status === "downloading"
            ? `Downloading ${state.version}${percent !== null ? ` · ${percent}%` : "…"}`
            : state.status === "restarting"
              ? `Version ${state.version} installed. Restarting…`
              : "Updates";
  return (
    <SettingsGroup title="About">
      <SettingsRow
        label={label}
        hint={state.status === "available" ? `You have ${state.currentVersion}${state.date ? ` · released ${timeAgo(state.date)}` : ""}` : "Updates are signed (Ed25519) and verified before they install"}
      >
        <Button busy={state.status === "checking"} disabled={state.status === "downloading" || state.status === "restarting"} onClick={() => void updater.check(true)}>
          Check for updates
        </Button>
        {state.status === "available" && (
          <Button variant="primary" onClick={() => void updater.install()}>
            Update &amp; restart
          </Button>
        )}
      </SettingsRow>
      {state.status === "available" && state.notes && (
        <div className="settings-row">
          <pre className="release-notes">{state.notes}</pre>
        </div>
      )}
      {state.status === "error" && <SettingsRow label={<ErrorText>{state.message}</ErrorText>} />}
    </SettingsGroup>
  );
}
