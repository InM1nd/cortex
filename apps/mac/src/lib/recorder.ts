/** Preference order: WKWebView records AAC in MP4; Chromium (dev preview) only WebM/Opus. */
export const AUDIO_MIME_CANDIDATES = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"] as const;

export function pickAudioMime(isTypeSupported: (type: string) => boolean): string | null {
  return AUDIO_MIME_CANDIDATES.find((type) => isTypeSupported(type)) ?? null;
}

export function micErrorMessage(error: unknown): string {
  const name = error instanceof DOMException || error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "No microphone access. Allow Cortex in System Settings → Privacy & Security → Microphone.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone found";
  if (name === "NotReadableError") return "The microphone is in use by another app";
  return `Couldn't start recording: ${error instanceof Error ? error.message : String(error)}`;
}

export interface Recording {
  mime: string;
  stop(): Promise<Uint8Array<ArrayBuffer>>;
  cancel(): void;
}

export async function startRecording(): Promise<Recording> {
  if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Audio recording isn't available in this window");
  }
  const mime = pickAudioMime((type) => MediaRecorder.isTypeSupported(type));
  if (!mime) throw new Error("No supported audio format");
  // Speech-sized: Gemini downmixes to 16 kHz mono anyway; 48 kbps mono still plays back fine as a voice note.
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
  const recorder = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 48_000 });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  const release = () => stream.getTracks().forEach((track) => track.stop());
  recorder.start(1000);
  return {
    mime: recorder.mimeType || mime,
    stop: () =>
      new Promise((resolve, reject) => {
        recorder.onstop = () => {
          release();
          new Blob(chunks, { type: mime }).arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject);
        };
        recorder.onerror = () => {
          release();
          reject(new Error("Recording failed"));
        };
        recorder.stop();
      }),
    cancel: () => {
      recorder.onstop = null;
      if (recorder.state !== "inactive") recorder.stop();
      release();
    },
  };
}
