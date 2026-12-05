import { MAX_ATTACHMENT_BYTES } from "@cortex/core";
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from "expo-audio";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useShareIntentContext } from "expo-share-intent";
import { useCallback, useEffect, useRef, useState, type ComponentRef } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { OutboxBanner } from "../../src/components/OutboxBanner";
import { Button, Chip, ErrorText } from "../../src/components/ui";
import { formatBytes, formatDuration } from "../../src/labels";
import { shareToDraft } from "../../src/lib/deepLinks";
import { fileSize, persistToOutbox } from "../../src/lib/files";
import { errorMessage, type NewAttachment } from "../../src/lib/outboxSync";
import { useApp } from "../../src/state/app";
import { colors, font, radius, space, touch } from "../../src/theme";

async function persistFiles(files: readonly NewAttachment[]): Promise<NewAttachment[]> {
  const stored: NewAttachment[] = [];
  for (const file of files) {
    const uri = await persistToOutbox(file.uri, file.name);
    const bytes = fileSize(uri) ?? file.bytes;
    if (bytes > MAX_ATTACHMENT_BYTES) throw new Error(`${file.name}: larger than 25 MB`);
    stored.push({ ...file, uri, bytes });
  }
  return stored;
}

export default function CaptureScreen() {
  const params = useLocalSearchParams<{ mode?: string; share?: string }>();
  const router = useRouter();
  const { engine, syncNow, online } = useApp();
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntentContext();

  const [text, setText] = useState("");
  const [files, setFiles] = useState<NewAttachment[]>([]);
  const [source, setSource] = useState<"android" | "share">("android");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);

  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recorderState = useAudioRecorderState(recorder, 500);

  const afterSave = useCallback(() => {
    setNotice(online ? "Saved, sending…" : "Saved. It will send when you're back online");
    // A successful flush bumps `syncedVersion`, which reloads the Inbox captures app-wide.
    void syncNow().then((result) => {
      if (result.synced > 0) setNotice("Sent to Inbox");
      else if (result.signedOut) setNotice("Saved. Sign in to send it");
      else if (result.failed > 0) setNotice("Saved, but sending failed. Tap Retry above");
      else if (result.interrupted) setNotice("Saved. It will send when the connection is back");
    });
  }, [online, syncNow]);

  const startRecording = useCallback(async () => {
    setError(null);
    setNotice(null);
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        setError("No microphone access. Allow it in Android settings.");
        return;
      }
      await setAudioModeAsync({ allowsRecording: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      setRecording(true);
    } catch (e) {
      setError(`Could not start recording: ${errorMessage(e)}`);
    }
  }, [recorder]);

  const stopRecording = useCallback(
    async (send: boolean) => {
      try {
        await recorder.stop();
        setRecording(false);
        await setAudioModeAsync({ allowsRecording: false });
        const uri = recorder.uri;
        if (!send || !uri) return;
        setSending(true);
        const localAudio = await persistToOutbox(uri, "voice.m4a", true);
        const attachments = await persistFiles(files);
        await engine.enqueue({ kind: "audio", source, local_audio_uri: localAudio, attachments });
        setFiles([]);
        setSource("android");
        afterSave();
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setSending(false);
      }
    },
    [recorder, files, engine, source, afterSave],
  );

  const sendText = useCallback(async () => {
    if (!text.trim() && files.length === 0) return;
    setSending(true);
    setError(null);
    try {
      const attachments = await persistFiles(files);
      await engine.enqueue({ kind: "text", source, raw_text: text, attachments });
      setText("");
      setFiles([]);
      setSource("android");
      afterSave();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSending(false);
    }
  }, [text, files, engine, source, afterSave]);

  // Deep links: widget / tile / shortcut. Params are cleared so a re-render does not re-trigger.
  useEffect(() => {
    if (params.mode === "voice") {
      router.setParams({ mode: "" });
      if (!recording) void startRecording();
    } else if (params.mode === "text") {
      router.setParams({ mode: "" });
      setTimeout(() => inputRef.current?.focus(), 150);
    }
  }, [params.mode, recording, router, startRecording]);

  useEffect(() => {
    if (!hasShareIntent) return;
    const draft = shareToDraft(shareIntent);
    setText((current) => [current.trim(), draft.text].filter(Boolean).join("\n"));
    setFiles((current) => [...current, ...draft.files]);
    setSource("share");
    setError(draft.rejected.length ? `Skipped: ${draft.rejected.map((r) => `${r.name} (${r.reason})`).join(", ")}` : null);
    setNotice("Received via Share");
    resetShareIntent();
  }, [hasShareIntent, shareIntent, resetShareIntent]);

  const addFiles = useCallback((picked: NewAttachment[]) => {
    const tooBig = picked.filter((file) => file.bytes > MAX_ATTACHMENT_BYTES);
    setFiles((current) => [...current, ...picked.filter((file) => file.bytes <= MAX_ATTACHMENT_BYTES)]);
    setError(tooBig.length ? `Larger than 25 MB: ${tooBig.map((f) => f.name).join(", ")}` : null);
  }, []);

  const pickDocument = useCallback(async () => {
    const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (result.canceled) return;
    addFiles(
      result.assets.map((asset) => ({
        uri: asset.uri,
        name: asset.name,
        mime: asset.mimeType ?? "application/octet-stream",
        bytes: asset.size ?? fileSize(asset.uri) ?? 0,
      })),
    );
  }, [addFiles]);

  const pickImage = useCallback(async () => {
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.85, allowsMultipleSelection: true });
    if (result.canceled) return;
    addFiles(
      result.assets.map((asset, index) => ({
        uri: asset.uri,
        name: asset.fileName ?? `photo-${index + 1}.jpg`,
        mime: asset.mimeType ?? "image/jpeg",
        bytes: asset.fileSize ?? fileSize(asset.uri) ?? 0,
      })),
    );
  }, [addFiles]);

  return (
    <KeyboardAvoidingView style={styles.root} behavior="height">
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <OutboxBanner />
        <TextInput
          ref={inputRef}
          value={text}
          onChangeText={setText}
          multiline
          placeholder="A thought, task, link… You can dictate with the keyboard"
          placeholderTextColor={colors.textFaint}
          selectionColor={colors.accent}
          style={styles.input}
          accessibilityLabel="Note text"
        />
        {files.length > 0 ? (
          <View style={styles.files}>
            {files.map((file, index) => (
              <Chip
                key={`${file.uri}-${index}`}
                label={`${file.name} · ${file.bytes ? formatBytes(file.bytes) : "?"}  ✕`}
                onPress={() => setFiles((current) => current.filter((_, i) => i !== index))}
              />
            ))}
          </View>
        ) : null}
        {notice ? <Text style={styles.notice}>{notice}</Text> : null}
        {error ? <ErrorText>{error}</ErrorText> : null}
      </ScrollView>

      <View style={styles.dock}>
        {recording ? (
          <View style={styles.recordingPanel}>
            <Text style={styles.timer} accessibilityLiveRegion="polite">
              ● {formatDuration(recorderState.durationMillis)}
            </Text>
            <View style={styles.row}>
              <Button label="Cancel" variant="danger" style={styles.flex} onPress={() => void stopRecording(false)} />
              <Button label="Send" variant="primary" style={styles.flex} busy={sending} onPress={() => void stopRecording(true)} />
            </View>
          </View>
        ) : (
          <>
            <View style={styles.row}>
              <Button label="File" style={styles.flex} onPress={() => void pickDocument()} accessibilityLabel="Attach file" />
              <Button label="Photo" style={styles.flex} onPress={() => void pickImage()} accessibilityLabel="Attach photo" />
              <Button
                label="Send"
                variant="primary"
                style={styles.flex}
                busy={sending}
                disabled={!text.trim() && files.length === 0}
                onPress={() => void sendText()}
              />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Start voice recording"
              onPress={() => void startRecording()}
              style={({ pressed }) => [styles.mic, pressed && { opacity: 0.8 }]}
            >
              <Text style={styles.micGlyph}>●</Text>
              <Text style={styles.micLabel}>Voice</Text>
            </Pressable>
          </>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, gap: space.md },
  input: {
    ...font.body,
    minHeight: 160,
    textAlignVertical: "top",
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.lg,
  },
  files: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  notice: { color: colors.success, fontSize: 15 },
  dock: {
    padding: space.lg,
    gap: space.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.bg,
  },
  row: { flexDirection: "row", gap: space.sm },
  flex: { flex: 1 },
  mic: {
    height: 88,
    borderRadius: radius.lg,
    backgroundColor: colors.record,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space.md,
    minHeight: touch,
  },
  micGlyph: { fontSize: 28, color: colors.text },
  micLabel: { fontSize: 22, fontWeight: "700", color: colors.text },
  recordingPanel: { gap: space.md, alignItems: "stretch" },
  timer: { fontSize: 40, fontWeight: "700", color: colors.record, textAlign: "center", fontVariant: ["tabular-nums"] },
});
