import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { Icon } from "../components/icons.tsx";
import { formatBytes, formatDuration } from "../labels.ts";
import { captureAccess, lastSignedInUserId } from "../lib/auth.ts";
import { loadConnection } from "../lib/config.ts";
import { readFiles } from "../lib/files.ts";
import { errorMessage, type NewCapture, type NewFile, type OutboxSyncEngine } from "../lib/outbox.ts";
import { clientRef, getOutboxEngine } from "../lib/outboxRuntime.ts";
import { micErrorMessage, startRecording, type Recording } from "../lib/recorder.ts";
import { currentShortcut, prettyShortcut } from "../lib/shortcut.ts";
import { defaultStore } from "../lib/storage.ts";
import { createCortexClient } from "../lib/supabase.ts";
import {
  CAPTURE_OPENED_EVENT,
  OUTBOX_CHANGED_EVENT,
  emitTauriEvent,
  hideCaptureWindow,
  isTauri,
  onTauriEvent,
  showMainWindow,
} from "../lib/tauriBridge.ts";

const ENTER_SENDS_KEY = "cortex.capture.enterSends";

/**
 * Spotlight panel (`capture` window). Needs no network and no live session: it queues into the
 * shared SQLite outbox under `lastSignedInUserId` and lets the main window flush.
 */
export function CaptureApp() {
  const [engine, setEngine] = useState<OutboxSyncEngine | null>(null);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<NewFile[]>([]);
  const [owner, setOwner] = useState(() => lastSignedInUserId());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [recording, setRecording] = useState<Recording | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [enterSends, setEnterSends] = useState(() => defaultStore().getItem(ENTER_SENDS_KEY) !== "0");
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    getOutboxEngine().then(setEngine, (e: unknown) => setError(`Local queue unavailable: ${errorMessage(e)}`));
    // Outside Tauri there is no main window to flush for us.
    if (!isTauri()) {
      const config = loadConnection();
      clientRef.current = config ? createCortexClient(config) : null;
    }
  }, []);

  const focusInput = useCallback(() => {
    setOwner(lastSignedInUserId());
    setError(null);
    textarea.current?.focus();
  }, []);

  useEffect(() => {
    let off: (() => void) | null = null;
    let disposed = false;
    void onTauriEvent(CAPTURE_OPENED_EVENT, focusInput).then((unlisten) => {
      if (disposed) unlisten();
      else off = unlisten;
    });
    window.addEventListener("focus", focusInput);
    focusInput();
    return () => {
      disposed = true;
      off?.();
      window.removeEventListener("focus", focusInput);
    };
  }, [focusInput]);

  // Timer ticks only while recording.
  useEffect(() => {
    if (!recording) return;
    const started = Date.now();
    setElapsed(0);
    const timer = setInterval(() => setElapsed(Date.now() - started), 250);
    return () => clearInterval(timer);
  }, [recording]);

  const close = useCallback(() => {
    recording?.cancel();
    setRecording(null);
    void hideCaptureWindow();
  }, [recording]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  const enqueueAll = async (captures: NewCapture[]) => {
    if (!engine) throw new Error("The queue is still loading");
    for (const capture of captures) await engine.enqueue(capture);
    setText("");
    setFiles([]);
    await hideCaptureWindow();
    if (isTauri()) await emitTauriEvent(OUTBOX_CHANGED_EVENT);
    else void engine.flush();
  };

  const submit = async (audio?: NewFile) => {
    const access = captureAccess(null, lastSignedInUserId());
    if (!access.allowed) {
      setOwner(null);
      return;
    }
    const trimmed = text.trim();
    const captures: NewCapture[] = [];
    if (audio) captures.push({ kind: "audio", audio, owner_id: access.ownerId, attachments: files });
    if (trimmed || (!audio && files.length > 0)) {
      captures.push({ kind: "text", raw_text: trimmed, owner_id: access.ownerId, ...(audio ? {} : { attachments: files }) });
    }
    if (captures.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await enqueueAll(captures);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleRecording = async () => {
    setError(null);
    if (recording) {
      const current = recording;
      setRecording(null);
      try {
        const bytes = await current.stop();
        await submit({ name: "voice", mime: current.mime, bytes });
      } catch (e) {
        setError(errorMessage(e));
      }
      return;
    }
    try {
      setRecording(await startRecording());
    } catch (e) {
      setError(micErrorMessage(e));
    }
  };

  const addFiles = async (list: Iterable<File>) => {
    const { files: read, rejected } = await readFiles(list);
    setFiles((current) => [...current, ...read]);
    setError(rejected.length > 0 ? rejected.join("; ") : null);
    textarea.current?.focus();
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length > 0) void addFiles(Array.from(event.dataTransfer.files));
  };

  if (!owner) {
    return (
      <div className="capture-panel capture-signed-out" data-tauri-drag-region>
        <p>Sign in to Cortex to use Quick Capture.</p>
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => void showMainWindow().then(hideCaptureWindow)}>
            Open Cortex
          </button>
          <button type="button" className="btn btn-ghost" onClick={close}>
            Close
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`capture-panel${dragging ? " dragging" : ""}`}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <div className="capture-head" data-tauri-drag-region>
        <span data-tauri-drag-region>Quick Capture</span>
        <span className="grow" data-tauri-drag-region />
        <span className="muted" data-tauri-drag-region>
          {prettyShortcut(currentShortcut())}
        </span>
        <button type="button" className="icon-btn capture-close" aria-label="Close" title="Close (Esc)" onClick={close}>
          <Icon name="close" />
        </button>
      </div>

      {recording ? (
        <div className="capture-recording" role="status">
          <span className="rec-dot" aria-hidden />
          <span className="rec-time">{formatDuration(elapsed)}</span>
          <span className="muted">Recording…</span>
        </div>
      ) : (
        <textarea
          ref={textarea}
          className="capture-input"
          value={text}
          placeholder={dragging ? "Drop to attach…" : "A thought, task, or link…  Drop files to attach."}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            if (event.metaKey || event.ctrlKey || (enterSends && !event.shiftKey)) {
              event.preventDefault();
              void submit();
            }
          }}
        />
      )}

      {files.length > 0 && (
        <div className="capture-files">
          {files.map((file, i) => (
            <span key={`${file.name}:${i}`} className="file-chip">
              {file.name} <span className="muted">{formatBytes(file.bytes.byteLength)}</span>
              <button type="button" aria-label={`Remove ${file.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      {error && (
        <p className="error capture-error" role="alert">
          {error}
        </p>
      )}

      <div className="capture-bar">
        <button
          type="button"
          className={`icon-btn mic${recording ? " on" : ""}`}
          aria-label={recording ? "Stop and send" : "Record a voice note"}
          title={recording ? "Stop and send" : "Record a voice note"}
          onClick={() => void toggleRecording()}
        >
          <Icon name={recording ? "stop" : "mic"} />
        </button>
        {recording ? (
          <button type="button" className="btn btn-ghost" onClick={() => (recording.cancel(), setRecording(null))}>
            Cancel
          </button>
        ) : (
          <button type="button" className="icon-btn" aria-label="Attach files" title="Attach files (up to 25 MB each)" onClick={() => fileInput.current?.click()}>
            <Icon name="attach" />
          </button>
        )}
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) void addFiles(Array.from(e.target.files));
            e.target.value = "";
          }}
        />
        <label className="check small muted capture-toggle">
          <input
            type="checkbox"
            checked={enterSends}
            onChange={(e) => {
              setEnterSends(e.target.checked);
              defaultStore().setItem(ENTER_SENDS_KEY, e.target.checked ? "1" : "0");
            }}
          />
          ↵ sends
        </label>
        <span className="grow" />
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || (!recording && !text.trim() && files.length === 0)}
          onClick={() => void (recording ? toggleRecording() : submit())}
        >
          {recording ? "Stop & Send" : "Send ⌘↵"}
        </button>
      </div>
    </div>
  );
}
