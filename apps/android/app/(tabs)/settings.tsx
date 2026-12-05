import { TriageEffortSchema, TriageProviderSchema, type Tables, type TablesUpdate } from "@cortex/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Modal, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { ConnectionForm } from "../../src/components/ConnectionForm";
import { Button, Card, Chip, ErrorText, Field, SectionTitle } from "../../src/components/ui";
import { effortLabel, RETENTION } from "../../src/labels";
import { errorMessage } from "../../src/lib/outboxSync";
import { checkForUpdate, downloadAndInstall, type UpdateCheck } from "../../src/lib/updater";
import { nativeUpdaterDeps } from "../../src/lib/updaterNative";
import { ensureUserDefaults } from "../../src/lib/supabase";
import { useApp, useClient } from "../../src/state/app";
import { colors, font, radius, space } from "../../src/theme";

type SettingsRow = Tables<"settings">;

const MODEL_PRESETS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "gemini-2.5-flash", "gpt-5-mini"] as const;
const PROVIDER_LABEL = { anthropic: "Anthropic", gemini: "Gemini", openai: "OpenAI" } as const;

export default function SettingsScreen() {
  const client = useClient();
  const router = useRouter();
  const { config, session, online, outbox, syncing, engine, syncNow, setConnection, signOut } = useApp();
  const [settings, setSettings] = useState<SettingsRow | null>(null);
  const [customModel, setCustomModel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [editServer, setEditServer] = useState(false);
  const [outboxBusy, setOutboxBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const read = () => client.from("settings").select("*").maybeSingle();
    let { data, error: loadError } = await read();
    if (!loadError && !data) {
      await ensureUserDefaults(client);
      ({ data, error: loadError } = await read());
    }
    if (loadError) setError(online ? loadError.message : "Offline: settings are unavailable");
    else setError(null);
    if (data) setSettings(data);
    if (data && !(MODEL_PRESETS as readonly string[]).includes(data.triage_model)) setCustomModel(data.triage_model);
  }, [client, online]);

  // Load once per client; afterwards retry only when the network comes back and nothing loaded yet.
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    setSettings(null);
    void loadRef.current();
  }, [client]);
  const wasOnline = useRef(online);
  useEffect(() => {
    if (online && !wasOnline.current && settings === null) void load();
    wasOnline.current = online;
  }, [online, settings, load]);

  const update = async (patch: TablesUpdate<"settings">) => {
    if (!settings) return;
    const previous = settings;
    setSettings({ ...settings, ...patch });
    setSaving(true);
    const { data, error: saveError } = await client
      .from("settings")
      .update(patch)
      .eq("owner_id", settings.owner_id)
      .select("*")
      .single();
    setSaving(false);
    if (saveError) {
      setSettings(previous);
      setError(saveError.message);
    } else {
      setSettings(data);
      setError(null);
    }
  };

  const outboxAction = async (key: string, action: () => Promise<unknown>) => {
    setOutboxBusy(key);
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setOutboxBusy(null);
    }
  };

  const failed = outbox.filter((item) => item.state === "failed").length;

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {error ? <ErrorText>{error}</ErrorText> : null}

      <SectionTitle>Triage{saving ? " · saving…" : ""}</SectionTitle>
      {settings ? (
        <Card>
          <Text style={font.small}>Provider</Text>
          <View style={styles.chips}>
            {TriageProviderSchema.options.map((provider) => (
              <Chip
                key={provider}
                label={PROVIDER_LABEL[provider]}
                selected={settings.triage_provider === provider}
                onPress={() => void update({ triage_provider: provider })}
              />
            ))}
          </View>
          <Text style={font.small}>Model</Text>
          <View style={styles.chips}>
            {MODEL_PRESETS.map((model) => (
              <Chip key={model} label={model} selected={settings.triage_model === model} onPress={() => void update({ triage_model: model })} />
            ))}
          </View>
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <Field value={customModel} onChangeText={setCustomModel} placeholder="Custom model" autoCapitalize="none" autoCorrect={false} />
            </View>
            <Button
              label="Set"
              disabled={!customModel.trim() || customModel.trim() === settings.triage_model}
              onPress={() => void update({ triage_model: customModel.trim() })}
            />
          </View>
          <Text style={font.small}>Effort</Text>
          <View style={styles.chips}>
            {TriageEffortSchema.options.map((effort) => (
              <Chip
                key={effort}
                label={effortLabel[effort]}
                selected={settings.triage_effort === effort}
                onPress={() => void update({ triage_effort: effort })}
              />
            ))}
          </View>
          <Text style={font.small}>Keep audio</Text>
          <View style={styles.chips}>
            {RETENTION.map((option) => (
              <Chip
                key={option.days}
                label={option.label}
                selected={settings.audio_retention_days === option.days}
                onPress={() => void update({ audio_retention_days: option.days })}
              />
            ))}
          </View>
        </Card>
      ) : (
        <Text style={font.small}>Loading…</Text>
      )}

      <SectionTitle>Outbox</SectionTitle>
      <Card>
        <Text style={font.body}>
          Queued: {outbox.length - failed} · Failed: {failed}
        </Text>
        {outbox
          .filter((item) => item.last_error)
          .slice(0, 3)
          .map((item) => (
            <Text key={item.client_id} style={font.small} numberOfLines={2}>
              {item.kind === "audio" ? "🎙" : "✎"} {item.last_error} (attempts: {item.attempts})
            </Text>
          ))}
        <Button
          label={syncing ? "Syncing…" : "Sync now"}
          variant="primary"
          busy={outboxBusy === "sync"}
          disabled={outbox.length === 0}
          onPress={() => void outboxAction("sync", syncNow)}
        />
        <View style={styles.row}>
          <Button
            label="Retry failed"
            style={{ flex: 1 }}
            busy={outboxBusy === "retry"}
            disabled={failed === 0}
            onPress={() => void outboxAction("retry", async () => {
              await engine.retryFailed();
              await syncNow();
            })}
          />
          <Button
            label="Discard stuck"
            variant="danger"
            style={{ flex: 1 }}
            busy={outboxBusy === "discard"}
            disabled={failed === 0}
            onPress={() => void outboxAction("discard", () => engine.discardFailed())}
          />
        </View>
      </Card>

      <UpdatesSection />

      <SectionTitle>Connection</SectionTitle>
      <Card>
        <Text style={font.body} numberOfLines={1}>{config?.url ?? "—"}</Text>
        <Text style={[font.small, { color: online ? colors.success : colors.warning }]}>{online ? "Online" : "Offline"}</Text>
        <Text style={font.small}>{session?.user.email ?? "Session expired: captures wait until you sign in"}</Text>
        {!session && <Button label="Sign in" variant="primary" onPress={() => router.push("/login")} />}
        <View style={styles.row}>
          <Button label="Change server" style={{ flex: 1 }} onPress={() => setEditServer(true)} />
          <Button label="Sign out" variant="danger" style={{ flex: 1 }} onPress={() => void signOut()} />
        </View>
      </Card>

      <Modal visible={editServer} transparent animationType="none" onRequestClose={() => setEditServer(false)}>
        <View style={styles.backdrop}>
          <View style={styles.sheet}>
            <Text style={font.heading}>Supabase server</Text>
            <Text style={font.small}>You will need to sign in again after changing the server.</Text>
            <ConnectionForm
              initial={config}
              onCancel={() => setEditServer(false)}
              onSave={async (next) => {
                setEditServer(false);
                await setConnection(next);
              }}
            />
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, gap: space.sm, paddingBottom: space.xxl },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  row: { flexDirection: "row", gap: space.sm, alignItems: "center" },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.7)", justifyContent: "flex-end" },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: space.xl,
    gap: space.md,
    borderTopWidth: 1,
    borderColor: colors.border,
  },
});

function UpdatesSection() {
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [busy, setBusy] = useState<"check" | "install" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const installed = nativeUpdaterDeps.installed();

  const run = async (kind: "check" | "install", action: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <SectionTitle>Updates</SectionTitle>
      <Card>
        <Text style={font.small}>
          Installed version {installed.version ?? "—"} (build {installed.versionCode ?? "—"})
        </Text>
        {check?.status === "up-to-date" && <Text style={font.body}>You have the latest version.</Text>}
        {check?.status === "available" && (
          <>
            <Text style={font.body}>Version {check.release.version} is available</Text>
            {check.release.releaseNotes.length > 0 && (
              <Text style={font.small} numberOfLines={12}>
                {check.release.releaseNotes}
              </Text>
            )}
          </>
        )}
        {error && <ErrorText>{error}</ErrorText>}
        <View style={styles.row}>
          <Button
            label="Check for updates"
            style={{ flex: 1 }}
            busy={busy === "check"}
            disabled={busy !== null}
            onPress={() => void run("check", async () => setCheck(await checkForUpdate(nativeUpdaterDeps)))}
          />
          {check?.status === "available" && (
            <Button
              label="Update"
              variant="primary"
              style={{ flex: 1 }}
              busy={busy === "install"}
              disabled={busy !== null}
              onPress={() => void run("install", () => downloadAndInstall(check.release, nativeUpdaterDeps))}
            />
          )}
        </View>
        <Text style={font.small}>The APK is downloaded only from GitHub releases and installed after a SHA-256 check.</Text>
      </Card>
    </>
  );
}
