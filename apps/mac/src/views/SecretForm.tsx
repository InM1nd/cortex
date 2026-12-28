import { decodeSecretText, looksLikeCredential, MAX_SECRET_BYTES, MAX_SECRET_DESCRIPTION_CHARS, secretFileKind, trimFinalNewline, type SecretKind } from "@cortex/core";
import { useEffect, useId, useRef, useState } from "react";
import { ProjectSelect } from "../components/ProjectSelect.tsx";
import { Button, Counter, ErrorText } from "../components/ui.tsx";
import { formatBytes, secretKindLabel } from "../labels.ts";
import { keepLineEndings, SecretConflictError, secretErrorText, type SecretMeta, type SecretsSession } from "../lib/secrets.ts";
import { useWorkspace } from "../state/workspace.tsx";

/** For fields that hold a secret: nothing may learn, correct or complete it. */
export const NO_ASSIST = { spellCheck: false, autoComplete: "off", autoCorrect: "off", autoCapitalize: "off" } as const;

/** Runs when the window is hidden, minimised or fully covered. */
export function useWhenHidden(action: () => void): void {
  const latest = useRef(action);
  latest.current = action;
  useEffect(() => {
    const onChange = () => {
      if (document.visibilityState === "hidden") latest.current();
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
}

type Value =
  /** Editing, value untouched. */
  | { from: "stored" }
  /** `original` is the stored text being edited, for its line endings. */
  | { from: "text"; text: string; original: string }
  /** A chosen file that is kept byte for byte and not shown. */
  | { from: "file"; data: Uint8Array };

const KINDS: SecretKind[] = ["value", "env", "file"];
const EMPTY: Value = { from: "text", text: "", original: "" };

/**
 * Adds a secret, or edits `secret`. The value stays in this component: no draft is saved, and it is cleared when the
 * window is hidden or the form is left.
 */
export function SecretForm({
  session,
  secret,
  project,
  announce,
  onClose,
}: {
  session: SecretsSession;
  secret: SecretMeta | null;
  /** Preselected for a new secret. */
  project: string | null;
  announce: (text: string) => void;
  onClose: (saved: SecretMeta | null) => void;
}) {
  const { projects, addProject } = useWorkspace();
  // The version being edited; the list may move on underneath.
  const [base] = useState(secret);
  const [name, setName] = useState("");
  const [description, setDescription] = useState(base?.description ?? "");
  const [projectKey, setProjectKey] = useState(base ? base.project_key : project);
  const [kind, setKind] = useState<SecretKind>(base?.kind ?? "value");
  const [filename, setFilename] = useState(base?.filename ?? null);
  const [value, setValue] = useState<Value>(base ? { from: "stored" } : EMPTY);
  const [masked, setMasked] = useState(true);
  const [busy, setBusy] = useState<"save" | "read" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const valueLabel = useId();

  const reset = () => {
    setValue(base ? { from: "stored" } : EMPTY);
    setKind(base?.kind ?? kind);
    setFilename(base?.filename ?? null);
  };
  useWhenHidden(() => {
    if (value.from === "stored" || (value.from === "text" && !value.text)) return;
    reset();
    announce("The value was cleared, because the window was hidden.");
  });

  const fail = (e: unknown) => {
    setError(secretErrorText(e));
    setConflict(e instanceof SecretConflictError);
  };

  const editStored = async () => {
    if (!base) return;
    setBusy("read");
    setError(null);
    try {
      const text = await session.readForEdit(base);
      if (text !== null) setValue({ from: "text", text, original: text });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const chooseFile = async (chosen: File) => {
    setError(null);
    try {
      if (chosen.size > MAX_SECRET_BYTES) throw new Error(`the file is larger than ${formatBytes(MAX_SECRET_BYTES)}`);
      const data = new Uint8Array(await chosen.arrayBuffer());
      const nextKind = secretFileKind(chosen.name);
      if (nextKind === "env") {
        const text = decodeSecretText(data);
        setValue({ from: "text", text, original: text });
      } else setValue({ from: "file", data });
      setKind(nextKind);
      setFilename(chosen.name);
    } catch (e) {
      fail(e);
    }
  };

  const pickKind = (next: SecretKind) => {
    setKind(next);
    // A chosen file belongs to the kind it was read as.
    if (value.from === "file") setValue(EMPTY);
    if (next === "value" || value.from === "file") setFilename(null);
  };

  const dataToSave = (): Uint8Array | null => {
    if (value.from === "stored") return null;
    if (value.from === "file") return value.data;
    const data = new TextEncoder().encode(keepLineEndings(value.original, value.text));
    return kind === "value" ? trimFinalNewline(data) : data;
  };

  const save = async () => {
    setBusy("save");
    setError(null);
    setConflict(false);
    try {
      const data = dataToSave();
      const draft = { kind, description: description.trim(), project_key: projectKey, filename };
      let saved: SecretMeta;
      if (base) saved = await session.update(base, { ...draft, data });
      else if (data) saved = await session.create(name.trim(), { ...draft, data });
      else return;
      onClose(saved);
      announce(base ? "Saved." : "Saved. Agent access is off.");
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const mask = kind === "value" && masked;
  return (
    <>
      <div className="note-toolbar">
        <span className="note-crumb">{base ? "Edit secret" : "New secret"}</span>
      </div>
      <form
        className="note-doc secret-doc stack"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {base ? (
          <h1 className="secret-title">{base.name}</h1>
        ) : (
          <label className="field">
            <span>Name</span>
            <input className="input mono" autoFocus required value={name} onChange={(e) => setName(e.target.value)} placeholder="prod-db-password" {...NO_ASSIST} />
          </label>
        )}
        <label className="field">
          <span>
            Description <Counter value={Array.from(description).length} max={MAX_SECRET_DESCRIPTION_CHARS} unit="" />
          </span>
          <input className="input" autoFocus={base !== null} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What it opens. Never the value itself" {...NO_ASSIST} />
        </label>
        {looksLikeCredential(`${name} ${description}`) && (
          <p className="tone-warning small" role="alert">
            This looks like a credential. Name and description are stored unencrypted.
          </p>
        )}
        <div className="field">
          <span>Project</span>
          <ProjectSelect value={projectKey} projects={projects} onAdd={addProject} onChange={setProjectKey} />
        </div>

        <div className="field" role="group" aria-labelledby={valueLabel}>
          <span id={valueLabel}>Value</span>
          {value.from === "stored" ? (
            <div className="row">
              <span className="muted grow">Unchanged</span>
              <Button busy={busy === "read"} disabled={busy !== null} onClick={() => void editStored()}>
                Edit current value
              </Button>
              <Button disabled={busy !== null} onClick={() => (setValue(EMPTY), setFilename(null))}>
                Replace
              </Button>
            </div>
          ) : (
            <>
              <div className="row">
                <div className="segmented" role="group" aria-label="Kind">
                  {KINDS.map((k) => (
                    <button key={k} type="button" className={k === kind ? "active" : ""} aria-pressed={k === kind} onClick={() => pickKind(k)}>
                      {secretKindLabel[k]}
                    </button>
                  ))}
                </div>
                <span className="grow" />
                <Button disabled={busy !== null} onClick={() => file.current?.click()}>
                  Choose file…
                </Button>
                {base && (
                  <Button disabled={busy !== null} onClick={reset}>
                    Keep stored value
                  </Button>
                )}
              </div>
              <input
                ref={file}
                type="file"
                hidden
                onChange={(e) => {
                  const chosen = e.target.files?.[0];
                  if (chosen) void chooseFile(chosen);
                  e.target.value = "";
                }}
              />
              {value.from === "file" ? (
                <p className="secret-file">
                  <b className="truncate">{filename}</b> <span className="muted">{formatBytes(value.data.length)}, kept exactly as it is</span>
                </p>
              ) : (
                <textarea
                  className={`input secret-input${mask ? " secret-masked" : ""}`}
                  rows={kind === "value" ? 3 : 12}
                  aria-labelledby={valueLabel}
                  value={value.text}
                  onChange={(e) => setValue({ ...value, text: e.target.value })}
                  placeholder={kind === "env" ? "NAME=value\n# comments and blank lines are kept" : "Paste it here"}
                  wrap={kind === "value" ? "soft" : "off"}
                  {...NO_ASSIST}
                />
              )}
              {kind === "value" && value.from === "text" && (
                <label className="check small">
                  <input type="checkbox" checked={!masked} onChange={(e) => setMasked(!e.target.checked)} /> Show the value
                </label>
              )}
              {kind === "env" && <p className="muted small">Variable names are stored unencrypted, so that you can find them; values never are.</p>}
            </>
          )}
        </div>

        <ErrorText>{error}</ErrorText>
        <div className="row">
          {!conflict && (
            <Button type="submit" variant="primary" busy={busy === "save"} disabled={busy !== null || (!base && !name.trim())}>
              Save
            </Button>
          )}
          <Button disabled={busy === "save"} onClick={() => onClose(null)}>
            {conflict ? "Discard my changes and show the latest" : "Cancel"}
          </Button>
          <span className="muted small grow">Nothing is kept until you save, and hiding the window clears the value.</span>
        </div>
      </form>
    </>
  );
}
