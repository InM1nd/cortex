import { MAX_ATTACHMENT_BYTES } from "@cortex/core";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { Redirect, Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ComponentRef } from "react";
import { BackHandler, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { BrandMark } from "../src/components/BrandMark";
import { OutboxBanner } from "../src/components/OutboxBanner";
import { Button, Dot, Icon, IconButton } from "../src/components/ui";
import { formatBytes, plural } from "../src/labels";
import { useVoiceRecorder } from "../src/lib/audioRecorder";
import { shareToDraft } from "../src/lib/deepLinks";
import { fileSize, persistToOutbox } from "../src/lib/files";
import { useShareIntentContext } from "../src/lib/nativeShell";
import { errorMessage, type NewAttachment } from "../src/lib/outboxSync";
import { useApp } from "../src/state/app";
import { makeStyles, useTheme } from "../src/state/uiStyle";
import { cardRadius, monoFamily, radius, space, touchLarge } from "../src/theme";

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
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntentContext();

  const [text, setText] = useState("");
  const [files, setFiles] = useState<NewAttachment[]>([]);
  const [source, setSource] = useState<"android" | "share">("android");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const recorder = useVoiceRecorder();

  const close = useCallback(() => {
    if (recording) void recorder.stop().catch(() => undefined);
    if (router.canGoBack()) router.back();
    else router.replace("/inbox");
  }, [recording, recorder, router]);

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
    } catch (e) {
      setError(`Could not start recording: ${errorMessage(e)}`);
    }
  }, [recorder]);

  const stopRecording = useCallback(
    async (send: boolean) => {
      try {
        const uri = await recorder.stop();
        setRecording(false);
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
            <View style={styles.status}>
              {notice && !error ? (
                <>
                  <Dot color={noticeColor} />
                  <Text style={[styles.statusText, { color: notice.tone === "success" ? colors.textSoft : noticeColor }]}>{notice.text}</Text>
                </>
              ) : null}
              {error ? <Text style={[styles.statusText, { color: colors.danger }]}>{error}</Text> : null}
            </View>
          ) : null}
        </View>
      </ScrollView>

      <View style={styles.dock}>
        {recording ? (
          <>
            <View style={styles.hud} accessibilityLiveRegion="polite">
              <Dot color={colors.record} size={9} />
              <Text style={styles.hudLabel}>REC</Text>
              <Text style={styles.timer}>{timer(recorder.durationMillis)}</Text>
              <Text style={styles.hudFormat}>m4a</Text>
            </View>
            <View style={styles.row}>
              <Button label="Cancel" variant="danger" icon="x" style={[styles.flex, styles.large]} onPress={() => void stopRecording(false)} />
              <Button
                label="Send voice"
                variant="primary"
                icon="arrow-up-right"
                style={[styles.flex, styles.large]}
                busy={sending}
                onPress={() => void stopRecording(true)}
              />
            </View>
          </>
        ) : (
          <>
            <View style={styles.row}>
              <Button label="File" icon="paperclip" onPress={() => void pickDocument()} accessibilityLabel="Attach file" />
              <Button label="Photo" icon="image" onPress={() => void pickImage()} accessibilityLabel="Attach photo" />
              <Button
                label="Send"
                variant="primary"
                icon="arrow-up-right"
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
              style={({ pressed }) => [styles.voice, pressed && { backgroundColor: colors.overlay }]}
            >
              <View style={styles.recordRing}>
                <Dot color={colors.record} size={10} />
              </View>
              <Text style={styles.voiceLabel}>Record voice</Text>
              <Icon name="mic" size={15} color={colors.textMuted} />
              <Text style={styles.voiceTag}>m4a</Text>
            </Pressable>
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
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  statusText: { flex: 1, fontSize: 12.5 },
  dock: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: space.md,
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.chrome,
  },
  row: { flexDirection: "row", gap: space.sm },
  flex: { flex: 1 },
  large: { minHeight: touchLarge },
  voice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    height: 52,
    paddingHorizontal: 14,
    borderRadius: radius.md,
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
  voiceLabel: { flex: 1, fontSize: 14.5, fontWeight: "500", color: colors.text },
  voiceTag: { ...font.monoSm, paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.xs, backgroundColor: colors.bg },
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
