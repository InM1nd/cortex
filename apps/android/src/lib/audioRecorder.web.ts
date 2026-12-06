import { useCallback, useEffect, useRef, useState } from "react";
import type { VoiceRecorder } from "./audioRecorder";

/** Browser preview: a timer-only recorder; the "recording" is an empty demo file. */
export function useVoiceRecorder(): VoiceRecorder {
  const [durationMillis, setDuration] = useState(0);
  const startedAt = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const clear = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);

  const start = useCallback(async () => {
    clear();
    startedAt.current = Date.now();
    setDuration(0);
    timer.current = setInterval(() => setDuration(Date.now() - (startedAt.current ?? Date.now())), 250);
  }, []);

  const stop = useCallback(async () => {
    clear();
    const began = startedAt.current;
    startedAt.current = null;
    setDuration(0);
    return began === null ? null : `demo:voice-${began}.m4a`;
  }, []);

  return { durationMillis, start, stop };
}
