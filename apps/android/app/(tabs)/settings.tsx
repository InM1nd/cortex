import { TriageEffortSchema, TriageProviderSchema, type Tables, type TablesUpdate } from "@cortex/core";
import { useCallback, useEffect, useState } from "react";
import { Modal, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { ConnectionForm } from "../../src/components/ConnectionForm";
import { Button, Card, Chip, ErrorText, Field, SectionTitle } from "../../src/components/ui";
import { errorMessage } from "../../src/lib/outboxSync";
import { checkForUpdate, downloadAndInstall, type UpdateCheck } from "../../src/lib/updater";
import { nativeUpdaterDeps } from "../../src/lib/updaterNative";
import { ensureUserDefaults } from "../../src/lib/supabase";
import { useApp, useClient } from "../../src/state/app";
import { colors, font, radius, space } from "../../src/theme";

type SettingsRow = Tables<"settings">;

const MODEL_PRESETS = ["claude-opus-5-5", "claude-haiku-5-5", "gemini-2.5-flash", "gpt-5-mini"] as const;
/** "never" maps to the DB maximum (3650 days); the CHECK allows 1..3650. */
const RETENTION = [
  { days: 7, label: "7 дн" },
  { days: 14, label: "14 дн" },
  { days: 30, label: "30 дн" },
  { days: 90, label: "90 дн" },
  { days: 3650, label: "Не удалять" },
] as const;
const PROVIDER_LABEL = { anthropic: "Anthropic", gemini: "Gemini", openai: "OpenAI" } as const;
const EFFORT_LABEL = { low: "Низкое", medium: "Среднее", high: "Высокое" } as const;

export default function SettingsScreen() {
  const client = useClient();
  const router = useRouter();
  const { config, session, online, outbox, engine, syncNow, setConnection, signOut } = useApp();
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
    if (loadError) setError(online ? loadError.message : "Офлайн: настройки недоступны");
    else setError(null);
    setSettings(data);
    if (data && !(MODEL_PRESETS as readonly string[]).includes(data.triage_model)) setCustomModel(data.triage_model);
  }, [client, online]);

  useEffect(() => {
    void load();
  }, [load]);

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

      <SectionTitle>Триаж{saving ? " · сохраняю…" : ""}</SectionTitle>
      {settings ? (
        <Card>
          <Text style={font.small}>Провайдер</Text>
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
          <Text style={font.small}>Модель</Text>
          <View style={styles.chips}>
            {MODEL_PRESETS.map((model) => (
              <Chip key={model} label={model} selected={settings.triage_model === model} onPress={() => void update({ triage_model: model })} />
            ))}
          </View>
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <Field value={customModel} onChangeText={setCustomModel} placeholder="Своя модель" autoCapitalize="none" autoCorrect={false} />
            </View>
            <Button
              label="Задать"
              disabled={!customModel.trim() || customModel.trim() === settings.triage_model}
              onPress={() => void update({ triage_model: customModel.trim() })}
            />
          </View>
          <Text style={font.small}>Усилие</Text>
          <View style={styles.chips}>
            {TriageEffortSchema.options.map((effort) => (
              <Chip
                key={effort}
                label={EFFORT_LABEL[effort]}
                selected={settings.triage_effort === effort}
                onPress={() => void update({ triage_effort: effort })}
              />
            ))}
          </View>
          <Text style={font.small}>Хранить аудио</Text>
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
        <Text style={font.small}>Загрузка…</Text>
      )}

      <SectionTitle>Очередь отправки</SectionTitle>
      <Card>
        <Text style={font.body}>
          В очереди: {outbox.length - failed} · Ошибки: {failed}
        </Text>
        {outbox
          .filter((item) => item.last_error)
          .slice(0, 3)
          .map((item) => (
            <Text key={item.client_id} style={font.small} numberOfLines={2}>
              {item.kind === "audio" ? "🎙" : "✎"} {item.last_error} (попыток: {item.attempts})
            </Text>
          ))}
        <Button
          label="Синхронизировать сейчас"
          variant="primary"
          busy={outboxBusy === "sync"}
          disabled={outbox.length === 0}
          onPress={() => void outboxAction("sync", syncNow)}
        />
        <View style={styles.row}>
          <Button
            label="Повторить ошибки"
            style={{ flex: 1 }}
            busy={outboxBusy === "retry"}
            disabled={failed === 0}
            onPress={() => void outboxAction("retry", async () => {
              await engine.retryFailed();
              await syncNow();
            })}
          />
          <Button
            label="Удалить застрявшие"
            variant="danger"
            style={{ flex: 1 }}
            busy={outboxBusy === "discard"}
            disabled={failed === 0}
            onPress={() => void outboxAction("discard", () => engine.discardFailed())}
          />
        </View>
      </Card>

      <UpdatesSection />

      <SectionTitle>Подключение</SectionTitle>
      <Card>
        <Text style={font.body} numberOfLines={1}>{config?.url ?? "—"}</Text>
        <Text style={[font.small, { color: online ? colors.success : colors.warning }]}>{online ? "В сети" : "Офлайн"}</Text>
        <Text style={font.small}>{session?.user.email ?? "Сессия истекла — захваты ждут входа"}</Text>
        {!session && <Button label="Войти" variant="primary" onPress={() => router.push("/login")} />}
        <View style={styles.row}>
          <Button label="Сменить сервер" style={{ flex: 1 }} onPress={() => setEditServer(true)} />
          <Button label="Выйти" variant="danger" style={{ flex: 1 }} onPress={() => void signOut()} />
        </View>
      </Card>

      <Modal visible={editServer} transparent animationType="none" onRequestClose={() => setEditServer(false)}>
        <View style={styles.backdrop}>
          <View style={styles.sheet}>
            <Text style={font.heading}>Сервер Supabase</Text>
            <Text style={font.small}>После смены сервера потребуется войти заново.</Text>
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
      <SectionTitle>Обновления</SectionTitle>
      <Card>
        <Text style={font.small}>
          Установлена версия {installed.version ?? "—"} (сборка {installed.versionCode ?? "—"})
        </Text>
        {check?.status === "up-to-date" && <Text style={font.body}>Установлена последняя версия.</Text>}
        {check?.status === "available" && (
          <>
            <Text style={font.body}>Доступна версия {check.release.version}</Text>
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
            label="Проверить обновления"
            style={{ flex: 1 }}
            busy={busy === "check"}
            disabled={busy !== null}
            onPress={() => void run("check", async () => setCheck(await checkForUpdate(nativeUpdaterDeps)))}
          />
          {check?.status === "available" && (
            <Button
              label="Обновить"
              variant="primary"
              style={{ flex: 1 }}
              busy={busy === "install"}
              disabled={busy !== null}
              onPress={() => void run("install", () => downloadAndInstall(check.release, nativeUpdaterDeps))}
            />
          )}
        </View>
        <Text style={font.small}>APK скачивается только из релизов GitHub и устанавливается после проверки SHA-256.</Text>
      </Card>
    </>
  );
}
