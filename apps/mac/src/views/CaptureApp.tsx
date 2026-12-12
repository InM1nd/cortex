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
import { createCortexClient, type CortexClient } from "../lib/supabase.ts";
import { appendDictation, refreshTranscribeRoute, transcribeRecording } from "../lib/transcribe.ts";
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

/** A stopped recording on its way to text; kept until it is text, a voice note, or discarded. */
type Dictation = { audio: NewFile; status: "transcribing" } | { audio: NewFile; status: "failed"; error: string };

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
  const [dictation, setDictation] = useState<Dictation | null>(null);
  const dictationRef = useRef<Dictation | null>(null);
  dictationRef.current = dictation;
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const ownClient = useRef<CortexClient | null>(null);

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

  // Leaving with an untranscribed recording queues it as a voice note instead of dropping it.
  const close = useCallback(() => {
    recording?.cancel();
    setRecording(null);
    const pending = dictationRef.current;
    const access = captureAccess(null, lastSignedInUserId());
    if (pending && engine && access.allowed) {
      dictationRef.current = null;
      setDictation(null);
      void engine.enqueue({ kind: "audio", audio: pending.audio, owner_id: access.ownerId }).then(async () => {
        if (isTauri()) await emitTauriEvent(OUTBOX_CHANGED_EVENT);
        else void engine.flush();
      });
    }
    void hideCaptureWindow();
  }, [recording, engine]);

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

  /** The main window owns the shared client; this window (its own JS context in Tauri) reads the same stored session. */
  const transcribeClient = (): CortexClient | null => {
    if (clientRef.current) return clientRef.current;
    if (!ownClient.current) {
      const config = loadConnection();
      ownClient.current = config ? createCortexClient(config) : null;
    }
    return ownClient.current;
  };

  const transcribe = async (audio: NewFile) => {
    const pending: Dictation = { audio, status: "transcribing" };
    dictationRef.current = pending;
    setDictation(pending);
    setError(null);
    try {
      const client = transcribeClient();
      if (!client) throw new Error("Not connected to a server");
      const transcript = await transcribeRecording(client, audio.bytes, audio.mime);
      if (dictationRef.current !== pending) return; // closed, sent or discarded meanwhile
      dictationRef.current = null;
      setDictation(null);
      if (transcript) setText((current) => appendDictation(current, transcript));
      else setError("Nothing to transcribe: no speech heard");
      setTimeout(() => textarea.current?.focus(), 0);
    } catch (e) {
      if (dictationRef.current !== pending) return;
      setDictation({ audio, status: "failed", error: errorMessage(e) });
    }
  };

  /** The previous path: the recording itself becomes an audio capture (transcribed on the server). */
  const sendVoiceNote = async (audio: NewFile) => {
    dictationRef.current = null;
    setDictation(null);
    await submit(audio);
  };

  const discardDictation = () => {
    dictationRef.current = null;
    setDictation(null);
    textarea.current?.focus();
  };

  /** Stop: "text" transcribes into the field, "voice" sends a voice note. */
  const stopRecording = async (then: "text" | "voice") => {
    if (!recording) return;
    const current = recording;
    setRecording(null);
    setError(null);
    try {
      const audio: NewFile = { name: "voice", mime: current.mime, bytes: await current.stop() };
      if (then === "voice") await submit(audio);
      else await transcribe(audio);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const toggleRecording = async () => {
    setError(null);
    if (recording) return stopRecording("text");
    try {
      setRecording(await startRecording());
      const client = transcribeClient();
      if (client) void refreshTranscribeRoute(client);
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

      {dictation?.status === "transcribing" && (
        <p className="capture-dictation" role="status">
          <span className="dictation-dot" aria-hidden />
          Transcribing…
        </p>
      )}
      {dictation?.status === "failed" && (
        <div className="capture-dictation failed" role="alert">
          <span className="error grow">{dictation.error.replace(/\.?$/, ".")} The recording is kept.</span>
          <button type="button" className="btn" onClick={() => void transcribe(dictation.audio)}>
            Retry
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void sendVoiceNote(dictation.audio)}>
            Send as voice note
          </button>
          <button type="button" className="btn btn-ghost" onClick={discardDictation}>
            Discard
          </button>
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
          aria-label={recording ? "Stop and transcribe" : "Dictate"}
          title={recording ? "Stop and transcribe" : "Dictate: record, then edit the text before sending"}
          disabled={dictation !== null}
          onClick={() => void toggleRecording()}
        >
          <Icon name={recording ? "stop" : "mic"} />
        </button>
        {recording ? (
          <>
            <button type="button" className="btn btn-ghost" onClick={() => (recording.cancel(), setRecording(null))}>
              Cancel
            </button>
            <button type="button" className="btn btn-ghost" title="Skip transcription: send the recording itself" onClick={() => void stopRecording("voice")}>
              Voice note
            </button>
          </>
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
          disabled={busy || dictation?.status === "transcribing" || (!recording && !text.trim() && files.length === 0)}
          onClick={() => void (recording ? stopRecording("text") : submit())}
        >
          {recording ? "Stop" : "Send ⌘↵"}
        </button>
      </div>
    </div>
  );
}
