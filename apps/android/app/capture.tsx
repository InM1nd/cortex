import { MAX_ATTACHMENT_BYTES } from "@cortex/core";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { Redirect, Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ComponentRef } from "react";
import { ActivityIndicator, BackHandler, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BrandMark } from "../src/components/BrandMark";
import { OutboxBanner } from "../src/components/OutboxBanner";
import { Button, Dot, Icon, IconButton } from "../src/components/ui";
import { formatBytes, plural } from "../src/labels";
import { useVoiceRecorder } from "../src/lib/audioRecorder";
import { shareToDraft } from "../src/lib/deepLinks";
import { fileSize, localFiles, persistToOutbox } from "../src/lib/files";
import { useShareIntentContext } from "../src/lib/nativeShell";
import { errorMessage, type NewAttachment } from "../src/lib/outboxSync";
import { createChunkedStorage } from "../src/lib/secureStorage";
import { secureStore } from "../src/lib/secureStore";
import { appendDictation, refreshTranscribeRoute, transcribeRecording } from "../src/lib/transcribe";
import { useApp, useClient } from "../src/state/app";
import { makeStyles, useTheme } from "../src/state/uiStyle";
import { cardRadius, monoFamily, radius, space, touchLarge } from "../src/theme";

/** Cached cloud-proxy route for dictation (see refreshTranscribeRoute). */
const routeStore = createChunkedStorage(secureStore);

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

/** "00:04" */
function timer(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

type Notice = { text: string; tone: "success" | "muted" | "warning" };

/** A stopped recording on its way to text; the file stays in the outbox dir until it is text or a voice note. */
type Dictation = { uri: string; status: "transcribing" } | { uri: string; status: "failed"; error: string };

/** Root stack screen (not a tab): opened by the `+` button, widgets, the tile, shortcuts and share intents. */
export default function CaptureRoute() {
  const { ready, access } = useApp();
  const { colors } = useTheme();
  if (!ready) return <View style={{ flex: 1, backgroundColor: colors.bg }} />;
  // Same gate as the tabs: an expired session while offline keeps the last user in.
  if (!access.allowed) return <Redirect href="/login" />;
  return <CaptureScreen />;
}

function CaptureScreen() {
  const { colors } = useTheme();
  const styles = useStyles();
  const params = useLocalSearchParams<{ mode?: string; share?: string }>();
  const router = useRouter();
  const { engine, syncNow, online } = useApp();
  const client = useClient();
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntentContext();

  const [text, setText] = useState("");
  const [files, setFiles] = useState<NewAttachment[]>([]);
  const [source, setSource] = useState<"android" | "share">("android");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dictation, setDictation] = useState<Dictation | null>(null);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const recorder = useVoiceRecorder();
  const insets = useSafeAreaInsets();
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", () => setKeyboardOpen(true));
    const hidden = Keyboard.addListener("keyboardDidHide", () => setKeyboardOpen(false));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);

  // Leaving with an untranscribed recording queues it as a voice note instead of dropping it.
  const dictationRef = useRef<Dictation | null>(null);
  dictationRef.current = dictation;
  const close = useCallback(() => {
    if (recording) void recorder.stop().catch(() => undefined);
    const pending = dictationRef.current;
    if (pending) {
      dictationRef.current = null;
      void engine.enqueue({ kind: "audio", source, local_audio_uri: pending.uri }).then(() => syncNow());
    }
    if (router.canGoBack()) router.back();
    else router.replace("/inbox");
  }, [recording, recorder, router, engine, source, syncNow]);

  // Opened cold from a widget or shortcut there is nothing underneath: back goes to Inbox, not out of the app.
  // Subscribed once; the ref sees the latest `close` (the recorder object changes every timer tick).
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      closeRef.current();
      return true;
    });
    return () => sub.remove();
  }, []);

  const afterSave = useCallback(() => {
    setNotice(online ? { text: "Saved, sending…", tone: "muted" } : { text: "Saved. It will send when you're back online", tone: "warning" });
    // A successful flush bumps `syncedVersion`, which reloads the Inbox captures app-wide.
    void syncNow().then((result) => {
      if (result.synced > 0) setNotice({ text: "Sent to Review", tone: "success" });
      else if (result.signedOut) setNotice({ text: "Saved. Sign in to send it", tone: "warning" });
      else if (result.failed > 0) setNotice({ text: "Saved, but sending failed. Tap Retry above", tone: "warning" });
      else if (result.interrupted) setNotice({ text: "Saved. It will send when the connection is back", tone: "warning" });
    });
  }, [online, syncNow]);

  const startRecording = useCallback(async () => {
    setError(null);
    setNotice(null);
    try {
      await recorder.start();
      setRecording(true);
      void refreshTranscribeRoute(client, routeStore);
    } catch (e) {
      setError(`Could not start recording: ${errorMessage(e)}`);
    }
  }, [client, recorder]);

  const transcribe = useCallback(
    async (uri: string) => {
      setDictation({ uri, status: "transcribing" });
      setError(null);
      try {
        const transcript = await transcribeRecording(client, await localFiles.read(uri), routeStore);
        if (dictationRef.current?.uri !== uri) return; // closed or sent as a voice note meanwhile
        dictationRef.current = null;
        setDictation(null);
        if (transcript) setText((current) => appendDictation(current, transcript));
        else setNotice({ text: "Nothing to transcribe: no speech heard", tone: "warning" });
        void localFiles.remove(uri);
        setTimeout(() => inputRef.current?.focus(), 50);
      } catch (e) {
        if (dictationRef.current?.uri !== uri) return;
        setDictation({ uri, status: "failed", error: online ? errorMessage(e) : "Offline: couldn't transcribe" });
      }
    },
    [client, online],
  );

  /** The pre-dictation path: the recording itself becomes an audio capture (transcribed on the server). */
  const sendVoiceNote = useCallback(
    async (localAudio: string) => {
      setSending(true);
      setError(null);
      try {
        const attachments = await persistFiles(files);
        await engine.enqueue({ kind: "audio", source, local_audio_uri: localAudio, attachments });
        dictationRef.current = null;
        setDictation(null);
        setFiles([]);
        setSource("android");
        afterSave();
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setSending(false);
      }
    },
    [files, engine, source, afterSave],
  );

  /** Stop: "text" dictates into the field, "voice" sends a voice note, "cancel" drops it. */
  const stopRecording = useCallback(
    async (then: "text" | "voice" | "cancel") => {
      try {
        const uri = await recorder.stop();
        setRecording(false);
        if (then === "cancel" || !uri) return;
        // Moved out of the recorder's temp file first, so a failed upload can always be retried.
        const localAudio = await persistToOutbox(uri, "voice.m4a", true);
        if (then === "voice") await sendVoiceNote(localAudio);
        else await transcribe(localAudio);
      } catch (e) {
        setRecording(false);
        setError(errorMessage(e));
      }
    },
    [recorder, sendVoiceNote, transcribe],
  );

  const discardDictation = useCallback(() => {
    const pending = dictationRef.current;
    dictationRef.current = null;
    setDictation(null);
    if (pending) void localFiles.remove(pending.uri);
  }, []);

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
    setNotice({ text: "Received via Share", tone: "muted" });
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

  const chars = Array.from(text).length;
  const meta = [`${chars} ch`, files.length > 0 ? plural(files.length, "file") : null].filter(Boolean).join(" · ");
  const noticeColor = notice?.tone === "success" ? colors.success : notice?.tone === "warning" ? colors.warning : colors.textFaint;

  return (
    <KeyboardAvoidingView style={styles.root} behavior="height">
      <Stack.Screen
        options={{
          headerShown: true,
          headerTitleAlign: "left",
          headerBackVisible: false,
          // `×` is the only way out; the web stack header ignores headerBackVisible.
          headerLeft: () => null,
          headerTitle: () => <BrandMark section="Capture" />,
          headerRight: () => <IconButton icon="x" size={36} color={colors.chromeText} accessibilityLabel="Close capture" onPress={close} />,
        }}
      />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <OutboxBanner />
        <View style={[styles.panel, (focused || recording) && { borderColor: colors.accent }]}>
          <View style={styles.panelHeader}>
            <Text style={styles.panelLabel}>CAPTURE</Text>
            <Text style={styles.panelMeta}>
              {source} · {meta}
            </Text>
          </View>
          <TextInput
            ref={inputRef}
            value={text}
            onChangeText={setText}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            multiline
            placeholder="Thought, task, link…"
            placeholderTextColor={colors.textFaint}
            selectionColor={colors.accent}
            style={styles.input}
            accessibilityLabel="Note text"
          />
          {files.length > 0 ? (
            <View style={styles.files}>
              {files.map((file, index) => (
                <View key={`${file.uri}-${index}`} style={styles.file}>
                  <Icon name="paperclip" size={12} color={colors.textMuted} />
                  <Text style={styles.fileName} numberOfLines={1}>
                    {file.name}
                  </Text>
                  <Text style={styles.fileSize}>{file.bytes ? formatBytes(file.bytes) : "?"}</Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${file.name}`}
                    hitSlop={8}
                    onPress={() => setFiles((current) => current.filter((_, i) => i !== index))}
                  >
                    <Icon name="x" size={13} color={colors.textMuted} />
                  </Pressable>
                </View>
              ))}
            </View>
          ) : null}
          {notice || error ? (
            <View style={styles.status} accessibilityLiveRegion="polite">
              {notice && !error ? (
                <>
                  <View style={styles.statusDot}>
                    <Dot color={noticeColor} />
                  </View>
                  <Text style={[styles.statusText, { color: notice.tone === "success" ? colors.textSoft : noticeColor }]}>{notice.text}</Text>
                </>
              ) : null}
              {error ? (
                <>
                  <Icon name="alert-circle" size={15} color={colors.danger} />
                  <Text style={[styles.statusText, { color: colors.danger }]}>{error}</Text>
                </>
              ) : null}
            </View>
          ) : null}
        </View>
      </ScrollView>

      {/* Above the gesture handle (bottom inset); the keyboard already covers it while open. */}
      <View style={[styles.dock, { paddingBottom: space.md + (keyboardOpen ? 0 : insets.bottom) }]}>
        {dictation ? (
          <View style={[styles.dictation, dictation.status === "failed" && { borderColor: colors.danger }]} accessibilityLiveRegion="polite">
            {dictation.status === "transcribing" ? (
              <View style={[styles.dictationHead, { alignItems: "center" }]}>
                <ActivityIndicator size="small" color={colors.accent} />
                <Text style={styles.dictationText}>Transcribing…</Text>
                <Text style={styles.hudFormat}>m4a</Text>
              </View>
            ) : (
              <>
                <View style={styles.dictationHead}>
                  <Icon name="alert-circle" size={15} color={colors.danger} />
                  <Text style={[styles.dictationText, { color: colors.textSoft }]}>{dictation.error}</Text>
                </View>
                <Text style={styles.dictationHint}>The recording is kept on this phone.</Text>
                <View style={styles.wrapRow}>
                  <Button label="Retry" icon="refresh-cw" size="sm" onPress={() => void transcribe(dictation.uri)} />
                  <Button label="Send as voice note" icon="mic" size="sm" busy={sending} style={styles.grow} onPress={() => void sendVoiceNote(dictation.uri)} />
                  <IconButton icon="trash-2" accessibilityLabel="Discard recording" onPress={discardDictation} />
                </View>
              </>
            )}
          </View>
        ) : null}
        {recording ? (
          <>
            <View style={styles.hud} accessibilityLiveRegion="polite">
              <Dot color={colors.record} size={9} />
              <Text style={styles.hudLabel}>REC</Text>
              <Text style={styles.timer}>{timer(recorder.durationMillis)}</Text>
              <Text style={styles.hudFormat}>m4a</Text>
            </View>
            <View style={styles.row}>
              <Button label="Cancel" variant="danger" icon="x" style={styles.large} onPress={() => void stopRecording("cancel")} accessibilityLabel="Cancel recording" />
              <Button label="Voice note" icon="mic" style={styles.large} onPress={() => void stopRecording("voice")} accessibilityLabel="Stop and send as voice note" />
              <Button
                label="Stop"
                variant="primary"
                icon="square"
                style={[styles.flex, styles.large]}
                onPress={() => void stopRecording("text")}
                accessibilityLabel="Stop and transcribe into the note"
              />
            </View>
          </>
        ) : (
          <>
            <View style={styles.row}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Attach file"
                onPress={() => void pickDocument()}
                style={({ pressed }) => [styles.tool, pressed && { backgroundColor: colors.overlay }]}
              >
                <Icon name="paperclip" size={19} color={colors.textSoft} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Attach photo"
                onPress={() => void pickImage()}
                style={({ pressed }) => [styles.tool, pressed && { backgroundColor: colors.overlay }]}
              >
                <Icon name="image" size={19} color={colors.textSoft} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Record voice and transcribe into the note"
                accessibilityState={{ disabled: dictation !== null }}
                disabled={dictation !== null}
                onPress={() => void startRecording()}
                style={({ pressed }) => [styles.voice, pressed && { backgroundColor: colors.overlay }, dictation !== null && { opacity: 0.4 }]}
              >
                <View style={styles.recordRing}>
                  <Dot color={colors.record} size={10} />
                </View>
                <Text style={styles.voiceLabel} numberOfLines={1}>
                  Record
                </Text>
              </Pressable>
              <Button
                label="Send"
                variant="primary"
                icon="arrow-up-right"
                style={[styles.flex, styles.large]}
                busy={sending}
                disabled={dictation?.status === "transcribing" || (!text.trim() && files.length === 0)}
                onPress={() => void sendText()}
              />
            </View>
          </>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles((colors, font) => ({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { flexGrow: 1, padding: space.lg, gap: space.md },
  panel: {
    flexGrow: 1,
    minHeight: 240,
    backgroundColor: colors.surface,
    borderRadius: cardRadius(colors),
    borderWidth: 1,
    borderColor: colors.input,
    overflow: "hidden",
  },
  panelHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  panelLabel: { ...font.monoSm, letterSpacing: 1.2 },
  panelMeta: { ...font.monoSm },
  input: {
    flexGrow: 1,
    minHeight: 160,
    fontSize: colors.skin === "desk" ? 17.5 : 16,
    lineHeight: colors.skin === "desk" ? 26 : 23,
    color: colors.text,
    textAlignVertical: "top",
    paddingHorizontal: 14,
    paddingVertical: space.md,
    backgroundColor: "transparent",
  },
  files: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: space.md, paddingBottom: space.md },
  file: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    maxWidth: "100%",
    height: 30,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
  },
  fileName: { fontSize: 12.5, color: colors.textSoft, maxWidth: 160 },
  fileSize: { ...font.monoSm },
  status: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  statusDot: { height: 19, justifyContent: "center" },
  statusText: { flex: 1, flexShrink: 1, fontSize: 13.5, lineHeight: 19 },
  dock: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: space.md,
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.chrome,
  },
  row: { flexDirection: "row", alignItems: "center", gap: space.sm },
  wrapRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm },
  grow: { flexGrow: 1 },
  flex: { flex: 1 },
  large: { minHeight: touchLarge },
  dictation: {
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.accentSurface,
    backgroundColor: colors.surface,
  },
  dictationHead: { flexDirection: "row", alignItems: "flex-start", gap: 10, minHeight: 24 },
  dictationText: { flex: 1, flexShrink: 1, fontSize: 14, lineHeight: 20, fontWeight: "500", color: colors.text },
  dictationHint: { ...font.small },
  tool: {
    width: touchLarge,
    height: touchLarge,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: colors.skin === "desk" ? radius.pill : radius.md,
    borderWidth: 1,
    borderColor: colors.input,
    backgroundColor: colors.surfaceRaised,
  },
  voice: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: touchLarge,
    paddingHorizontal: 12,
    borderRadius: colors.skin === "desk" ? radius.pill : radius.md,
    borderWidth: 1,
    borderColor: colors.input,
    backgroundColor: colors.surfaceRaised,
  },
  recordRing: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: colors.accentSurface,
    alignItems: "center",
    justifyContent: "center",
  },
  voiceLabel: { fontSize: 14.5, fontWeight: "600", color: colors.text },
  hud: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    height: 64,
    paddingHorizontal: 16,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.accentSurface,
    backgroundColor: colors.surface,
  },
  hudLabel: { fontFamily: monoFamily, fontSize: 11, fontWeight: "700", color: colors.record, letterSpacing: 1.5 },
  timer: { flex: 1, fontFamily: monoFamily, fontSize: 30, fontWeight: "600", color: colors.text, fontVariant: ["tabular-nums"], textAlign: "center" },
  hudFormat: { ...font.monoSm },
}));
