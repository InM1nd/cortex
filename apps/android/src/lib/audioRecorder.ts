import {
  RecordingPresets,
  type RecordingOptions,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from "expo-audio";
import { useCallback } from "react";

export interface VoiceRecorder {
  durationMillis: number;
  /** Throws with an English message when the microphone is unavailable. */
  start(): Promise<void>;
  /** Stops and returns the recorded file URI (null when nothing was recorded). */
  stop(): Promise<string | null>;
}

/**
 * Speech-sized AAC: Gemini downmixes to 16 kHz mono anyway, so HIGH_QUALITY's 128 kbps stereo only made
 * uploads ~3x bigger. 48 kbps mono stays fine for playing a voice note back.
 */
const SPEECH_RECORDING: RecordingOptions = {
  ...RecordingPresets.HIGH_QUALITY,
  sampleRate: 24000,
  numberOfChannels: 1,
  bitRate: 48000,
};

/** expo-audio m4a recorder (web: `audioRecorder.web.ts` simulates one). */
export function useVoiceRecorder(): VoiceRecorder {
  const recorder = useAudioRecorder(SPEECH_RECORDING);
  const state = useAudioRecorderState(recorder, 500);

  const start = useCallback(async () => {
    const permission = await requestRecordingPermissionsAsync();
    if (!permission.granted) throw new Error("No microphone access. Allow it in Android settings.");
    await setAudioModeAsync({ allowsRecording: true });
    await recorder.prepareToRecordAsync();
    recorder.record();
  }, [recorder]);

  const stop = useCallback(async () => {
    await recorder.stop();
    await setAudioModeAsync({ allowsRecording: false });
    return recorder.uri;
  }, [recorder]);

  return { durationMillis: state.durationMillis, start, stop };
}
