import { TriageEffortSchema, TriageProviderSchema, type Tables, type TablesUpdate } from "@cortex/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { ConnectionForm } from "../../src/components/ConnectionForm";
import { ProjectEditor, Swatch } from "../../src/components/ProjectEditor";
import { ProjectTile } from "../../src/components/ProjectGlyph";
import { AddProjectModal } from "../../src/components/ProjectPicker";
import { Button, Chip, Dot, ErrorText, Field, Icon, Segmented, SettingsGroup, SettingsRow, Sheet } from "../../src/components/ui";
import { effortLabel, projectLabel, providerLabel, RETENTION } from "../../src/labels";
import type { ProjectRow } from "../../src/lib/notes";
import { errorMessage } from "../../src/lib/outboxSync";
import { checkForUpdate, downloadAndInstall, type UpdateCheck } from "../../src/lib/updater";
import { nativeUpdaterDeps } from "../../src/lib/updaterNative";
import { ensureUserDefaults } from "../../src/lib/supabase";
import { useApp, useClient } from "../../src/state/app";
import { useWorkspace } from "../../src/state/workspace";
import { makeStyles, useTheme } from "../../src/state/uiStyle";
import { ACCENT_NAMES, ACCENTS, monoFamily, radius, resolveAccent, SKINS, space, THEME_PREFS, type Accent } from "../../src/theme";

type SettingsRow = Tables<"settings">;

const MODEL_PRESETS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "gemini-3.5-flash", "gpt-5-mini"] as const;

export default function SettingsScreen() {
  const { colors, font } = useTheme();
  const styles = useStyles();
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
  const queued = outbox.length - failed;
  const errors = outbox.filter((item) => item.last_error).slice(0, 3);

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {error ? <ErrorText>{error}</ErrorText> : null}

      <AppearanceSection />
      <ProjectsSection />

      <SettingsGroup title="AI sorting" aside={saving ? <Text style={font.monoSm}>saving…</Text> : null}>
        {settings ? (
          <>
            <SettingsRow first stacked label="Provider">
              <View style={styles.chips}>
                {TriageProviderSchema.options.map((provider) => (
                  <Chip
                    key={provider}
                    label={providerLabel[provider]}
                    selected={settings.triage_provider === provider}
                    onPress={() => void update({ triage_provider: provider })}
                  />
                ))}
              </View>
            </SettingsRow>
            <SettingsRow stacked label="Model" hint={settings.triage_model}>
              <View style={styles.chips}>
                {MODEL_PRESETS.map((model) => (
                  <Chip key={model} label={model} selected={settings.triage_model === model} onPress={() => void update({ triage_model: model })} />
                ))}
              </View>
              <View style={styles.row}>
                <View style={{ flex: 1 }}>
                  <Field value={customModel} onChangeText={setCustomModel} placeholder="Custom model" autoCapitalize="none" autoCorrect={false} mono />
                </View>
                <Button
                  label="Set"
                  disabled={!customModel.trim() || customModel.trim() === settings.triage_model}
                  onPress={() => void update({ triage_model: customModel.trim() })}
                />
              </View>
            </SettingsRow>
            <SettingsRow stacked label="Effort">
              <Segmented
                options={TriageEffortSchema.options.map((effort) => ({ value: effort, label: effortLabel[effort] }))}
                value={settings.triage_effort}
                onChange={(effort) => void update({ triage_effort: effort })}
              />
            </SettingsRow>
            <SettingsRow stacked label="Keep audio" hint="Voice recordings are deleted after this period">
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
            </SettingsRow>
          </>
        ) : (
          <SettingsRow first label="Loading…" />
        )}
      </SettingsGroup>

      <SettingsGroup title="Sync">
        <SettingsRow first label="Queued">
          <Text style={[styles.stat, queued > 0 && { color: colors.warning }]}>{queued}</Text>
        </SettingsRow>
        <SettingsRow label="Failed">
          <Text style={[styles.stat, failed > 0 && { color: colors.danger }]}>{failed}</Text>
        </SettingsRow>
        {errors.length > 0 ? (
          <SettingsRow stacked label="Recent errors">
            {errors.map((item) => (
              <View key={item.client_id} style={styles.errorLine}>
                <Icon name={item.kind === "audio" ? "mic" : "edit-2"} size={12} color={colors.textMuted} />
                <Text style={styles.errorText} numberOfLines={2}>
                  {item.last_error}
                </Text>
                <Text style={font.monoSm}>×{item.attempts}</Text>
              </View>
            ))}
          </SettingsRow>
        ) : null}
        <SettingsRow stacked label="Actions">
          <View style={styles.row}>
            <Button
              label={syncing ? "Syncing…" : "Sync now"}
              icon="refresh-cw"
              size="sm"
              busy={outboxBusy === "sync"}
              disabled={outbox.length === 0}
              onPress={() => void outboxAction("sync", syncNow)}
            />
            <Button
              label="Retry failed"
              size="sm"
              busy={outboxBusy === "retry"}
              disabled={failed === 0}
              onPress={() =>
                void outboxAction("retry", async () => {
                  await engine.retryFailed();
                  await syncNow();
                })
              }
            />
            <Button
              label="Discard stuck"
              variant="danger"
              size="sm"
              busy={outboxBusy === "discard"}
              disabled={failed === 0}
              onPress={() => void outboxAction("discard", () => engine.discardFailed())}
            />
          </View>
        </SettingsRow>
      </SettingsGroup>

      <UpdatesSection />

      <SettingsGroup title="Account">
        <SettingsRow first label="Server">
          <View style={styles.status}>
            <Dot color={online ? colors.success : colors.textFaint} />
            <Text style={styles.stat}>{online ? "online" : "offline"}</Text>
          </View>
        </SettingsRow>
        <SettingsRow stacked label="URL">
          <Text style={styles.monoValue} numberOfLines={1} selectable>
            {config?.url ?? "—"}
          </Text>
        </SettingsRow>
        <SettingsRow stacked label="Email">
          <Text style={[styles.monoValue, !session && { color: colors.warning }]}>
            {session?.user.email ?? "Session expired: captures wait until you sign in"}
          </Text>
        </SettingsRow>
        <SettingsRow stacked label="Actions">
          <View style={styles.row}>
            {!session ? <Button label="Sign in" variant="primary" size="sm" onPress={() => router.push("/login")} /> : null}
            <Button label="Change server" size="sm" onPress={() => setEditServer(true)} />
            <Button label="Sign out" variant="danger" size="sm" onPress={() => void signOut()} />
          </View>
        </SettingsRow>
      </SettingsGroup>

      <Sheet visible={editServer} onClose={() => setEditServer(false)}>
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
      </Sheet>
    </ScrollView>
  );
}

const useStyles = makeStyles((colors, font) => ({
  control: { marginTop: space.sm },
  swatches: { flexDirection: "row", flexWrap: "wrap", gap: 2, marginTop: space.sm, alignItems: "center" },
  previewStrip: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 10 },
  previewDot: { width: 8, height: 8, borderRadius: 4 },
  previewText: { flex: 1, fontSize: 12.5 },
  projectRow: { flexDirection: "row", alignItems: "center", gap: space.md, paddingHorizontal: 14, minHeight: 56, paddingVertical: 10 },
  divider: { borderTopWidth: 1, borderTopColor: colors.border },
  projectTitle: { fontSize: 14, fontWeight: "500", color: colors.text },
  projectKey: { fontFamily: monoFamily, fontSize: 11, color: colors.textMuted, marginTop: 2 },
  addTile: {
    width: 32,
    height: 32,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  root: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, gap: space.xl, paddingBottom: space.xxl },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: space.sm },
  row: { flexDirection: "row", flexWrap: "wrap", gap: space.sm, alignItems: "center", marginTop: space.sm },
  stat: { fontFamily: monoFamily, fontSize: 13, color: colors.textSoft, fontVariant: ["tabular-nums"] },
  status: { flexDirection: "row", alignItems: "center", gap: 6 },
  monoValue: { fontFamily: monoFamily, fontSize: 12, color: colors.textSoft, marginTop: 2 },
  errorLine: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 6 },
  errorText: { flex: 1, fontSize: 12.5, lineHeight: 17, color: colors.textMuted },
  note: { fontSize: 12, lineHeight: 17, color: colors.textFaint, marginTop: space.sm },
}));

function UpdatesSection() {
  const styles = useStyles();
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
    <SettingsGroup title="Updates">
      <SettingsRow first label="Installed">
        <Text style={styles.stat}>
          {installed.version ?? "—"} ({installed.versionCode ?? "—"})
        </Text>
      </SettingsRow>
      {check?.status === "up-to-date" ? <SettingsRow label="Latest" hint="You have the latest version." /> : null}
      {check?.status === "available" ? (
        <SettingsRow stacked label={`Version ${check.release.version} is available`}>
          {check.release.releaseNotes.length > 0 ? (
            <Text style={styles.errorText} numberOfLines={12}>
              {check.release.releaseNotes}
            </Text>
          ) : null}
        </SettingsRow>
      ) : null}
      <SettingsRow stacked label="Check">
        {error ? <ErrorText>{error}</ErrorText> : null}
        <View style={styles.row}>
          <Button
            label="Check for updates"
            size="sm"
            icon="refresh-cw"
            busy={busy === "check"}
            disabled={busy !== null}
            onPress={() => void run("check", async () => setCheck(await checkForUpdate(nativeUpdaterDeps)))}
          />
          {check?.status === "available" ? (
            <Button
              label="Install update"
              variant="primary"
              size="sm"
              busy={busy === "install"}
              disabled={busy !== null}
              onPress={() => void run("install", () => downloadAndInstall(check.release, nativeUpdaterDeps))}
            />
          ) : null}
        </View>
        <Text style={styles.note}>The APK is downloaded only from GitHub releases and installed after a SHA-256 check.</Text>
      </SettingsRow>
    </SettingsGroup>
  );
}

function AppearanceSection() {
  const { skin, theme, accent, reviewLayout, notesDensity, resolvedTheme, colors, setUiStyle } = useTheme();
  const styles = useStyles();
  const skinAccent = resolveAccent("skin", skin);
  const accents: { value: Accent; label: string; color: string }[] = [
    { value: "skin", label: `Default (${ACCENTS[skinAccent].label})`, color: ACCENTS[skinAccent][resolvedTheme] },
    ...ACCENT_NAMES.map((name) => ({ value: name as Accent, label: ACCENTS[name].label, color: ACCENTS[name][resolvedTheme] })),
  ];
  return (
    <SettingsGroup title="Appearance">
      <SettingsRow first stacked label="Style" hint="Console: dark and dense. Desk: light, larger text for reading.">
        <View style={styles.control}>
          <Segmented options={SKINS} value={skin} onChange={(value) => setUiStyle({ skin: value })} />
        </View>
      </SettingsRow>
      <SettingsRow stacked label="Theme">
        <View style={styles.control}>
          <Segmented options={THEME_PREFS} value={theme} onChange={(value) => setUiStyle({ theme: value })} />
        </View>
      </SettingsRow>
      <SettingsRow stacked label="Accent" hint={accents.find((a) => a.value === accent)?.label ?? "Default"}>
        <View style={styles.swatches}>
          {accents.map((option) => (
            <Swatch
              key={option.value}
              color={option.color}
              {...(option.value === "skin" ? { label: "A" } : {})}
              selected={accent === option.value}
              accessibilityLabel={`Accent ${option.label}`}
              onPress={() => setUiStyle({ accent: option.value })}
            />
          ))}
        </View>
      </SettingsRow>
      <SettingsRow stacked label="Review layout">
        <View style={styles.control}>
          <Segmented
            options={[
              { value: "cards", label: "Cards", icon: "layers" },
              { value: "list", label: "List", icon: "list" },
            ]}
            value={reviewLayout}
            onChange={(value) => setUiStyle({ reviewLayout: value })}
          />
        </View>
      </SettingsRow>
      <SettingsRow stacked label="Notes density">
        <View style={styles.control}>
          <Segmented
            options={[
              { value: "detailed", label: "Detailed" },
              { value: "compact", label: "Compact" },
            ]}
            value={notesDensity}
            onChange={(value) => setUiStyle({ notesDensity: value })}
          />
        </View>
      </SettingsRow>
      <View style={[styles.previewStrip, { backgroundColor: colors.accentSurface }]}>
        <View style={[styles.previewDot, { backgroundColor: colors.accent }]} />
        <Text style={[styles.previewText, { color: colors.text }]}>Accent marks the primary action and unread counts.</Text>
      </View>
    </SettingsGroup>
  );
}

function ProjectsSection() {
  const { projects } = useWorkspace();
  const { colors } = useTheme();
  const styles = useStyles();
  const [editing, setEditing] = useState<ProjectRow | null>(null);
  const [adding, setAdding] = useState(false);
  // Shared last: it is the cross-project bucket, not a repository.
  const ordered = [...projects.filter((p) => p.key !== "_shared"), ...projects.filter((p) => p.key === "_shared")];
  return (
    <SettingsGroup title="Projects" aside={<Text style={styles.stat}>{projects.length}</Text>}>
      {ordered.map((project, index) => (
        <Pressable
          key={project.key}
          accessibilityRole="button"
          accessibilityLabel={`Edit ${project.title || projectLabel(project.key)}`}
          onPress={() => setEditing(project)}
          style={({ pressed }) => [styles.projectRow, index > 0 && styles.divider, pressed && { backgroundColor: colors.rowHover }]}
        >
          <ProjectTile projectKey={project.key} size={32} />
          <View style={{ flex: 1 }}>
            <Text style={styles.projectTitle} numberOfLines={1}>
              {project.title || projectLabel(project.key)}
            </Text>
            <Text style={styles.projectKey} numberOfLines={1}>
              {project.key}
            </Text>
          </View>
          <Icon name="chevron-right" size={15} color={colors.textFaint} />
        </Pressable>
      ))}
      <Pressable
        accessibilityRole="button"
        onPress={() => setAdding(true)}
        style={({ pressed }) => [styles.projectRow, ordered.length > 0 && styles.divider, pressed && { backgroundColor: colors.rowHover }]}
      >
        <View style={styles.addTile}>
          <Icon name="plus" size={15} color={colors.textSoft} />
        </View>
        <Text style={[styles.projectTitle, { color: colors.textSoft, flex: 1 }]}>Add project</Text>
      </Pressable>
      <ProjectEditor project={editing} onClose={() => setEditing(null)} />
      <AddProjectModal visible={adding} onClose={() => setAdding(false)} />
    </SettingsGroup>
  );
}
