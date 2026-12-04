/** Preference order: WKWebView records AAC in MP4; Chromium (dev preview) only WebM/Opus. */
export const AUDIO_MIME_CANDIDATES = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"] as const;

export function pickAudioMime(isTypeSupported: (type: string) => boolean): string | null {
  return AUDIO_MIME_CANDIDATES.find((type) => isTypeSupported(type)) ?? null;
}

export function micErrorMessage(error: unknown): string {
  const name = error instanceof DOMException || error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Нет доступа к микрофону. Разрешите Cortex в Системные настройки → Конфиденциальность и безопасность → Микрофон.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "Микрофон не найден";
  if (name === "NotReadableError") return "Микрофон занят другим приложением";
  return `Не удалось начать запись: ${error instanceof Error ? error.message : String(error)}`;
}

export interface Recording {
  mime: string;
  stop(): Promise<Uint8Array<ArrayBuffer>>;
  cancel(): void;
}

export async function startRecording(): Promise<Recording> {
  if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Запись звука недоступна в этом окне");
  }
  const mime = pickAudioMime((type) => MediaRecorder.isTypeSupported(type));
  if (!mime) throw new Error("Нет поддерживаемого аудиоформата");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const recorder = new MediaRecorder(stream, { mimeType: mime });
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
          reject(new Error("Ошибка записи"));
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
