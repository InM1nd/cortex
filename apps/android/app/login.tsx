import { Redirect } from "expo-router";
import { useState } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ConnectionForm } from "../src/components/ConnectionForm";
import { Button, Dot, ErrorText, Field, Icon, Segmented } from "../src/components/ui";
import { errorMessage } from "../src/lib/outboxSync";
import { ensureUserDefaults } from "../src/lib/supabase";
import { useApp } from "../src/state/app";
import { colors, font, monoFamily, radius, space, touchLarge } from "../src/theme";

type Mode = "password" | "otp";

export default function LoginScreen() {
  const { client, config, session, setConnection } = useApp();
  const [mode, setMode] = useState<Mode>("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [editServer, setEditServer] = useState(config === null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  if (session) return <Redirect href="/" />;

  const run = async (key: string, action: () => Promise<void>) => {
    if (!client) {
      setEditServer(true);
      setError("Set the server first");
      return;
    }
    setBusy(key);
    setError(null);
    setInfo(null);
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const cleanEmail = email.trim().toLowerCase();

  const signIn = () =>
    run("signin", async () => {
      const { data, error: authError } = await client!.auth.signInWithPassword({ email: cleanEmail, password });
      if (authError) throw authError;
      if (data.session) await ensureUserDefaults(client!);
    });

  const signUp = () =>
    run("signup", async () => {
      const { data, error: authError } = await client!.auth.signUp({ email: cleanEmail, password });
      if (authError) throw authError;
      if (data.session) await ensureUserDefaults(client!);
      else setInfo("Account created. Confirm your email, then sign in.");
    });

  const sendCode = () =>
    run("send", async () => {
      const { error: authError } = await client!.auth.signInWithOtp({ email: cleanEmail, options: { shouldCreateUser: true } });
      if (authError) throw authError;
      setCodeSent(true);
      setInfo("Code sent to your email");
    });

  const verifyCode = () =>
    run("verify", async () => {
      const { data, error: authError } = await client!.auth.verifyOtp({ email: cleanEmail, token: code.trim(), type: "email" });
      if (authError) throw authError;
      if (data.session) await ensureUserDefaults(client!);
    });

  return (
    <SafeAreaView style={styles.root}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="height">
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.brand}>
            <View style={styles.mark}>
              <Dot color={colors.accent} size={8} />
            </View>
            <Text style={styles.title}>Cortex</Text>
            <Text style={styles.tagline}>Voice, text and files become notes and tasks.</Text>
          </View>

          <View style={styles.form}>
            <Segmented
              options={[
                { value: "password", label: "Password" },
                { value: "otp", label: "Email code" },
              ]}
              value={mode}
              onChange={setMode}
            />
            <Field
              label="Email"
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoComplete="email"
              keyboardType="email-address"
              autoCorrect={false}
              placeholder="you@example.com"
            />

            {mode === "password" ? (
              <>
                <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="password" />
                <Button
                  label="Sign In"
                  variant="primary"
                  style={styles.primary}
                  busy={busy === "signin"}
                  disabled={!cleanEmail || !password}
                  onPress={() => void signIn()}
                />
                <Button
                  label="Create account"
                  variant="ghost"
                  busy={busy === "signup"}
                  disabled={!cleanEmail || password.length < 6}
                  onPress={() => void signUp()}
                />
              </>
            ) : (
              <>
                {codeSent ? (
                  <Field label="Code from email" value={code} onChangeText={setCode} keyboardType="number-pad" autoComplete="one-time-code" mono />
                ) : null}
                {codeSent ? (
                  <Button
                    label="Verify"
                    variant="primary"
                    style={styles.primary}
                    busy={busy === "verify"}
                    disabled={code.trim().length < 6}
                    onPress={() => void verifyCode()}
                  />
                ) : null}
                <Button
                  label={codeSent ? "Send again" : "Get code"}
                  variant={codeSent ? "secondary" : "primary"}
                  style={codeSent ? undefined : styles.primary}
                  busy={busy === "send"}
                  disabled={!cleanEmail}
                  onPress={() => void sendCode()}
                />
                <Text style={font.small}>
                  Email codes need SMTP on the server (Supabase Cloud). For a home server, sign in with a password.
                </Text>
              </>
            )}
            {info ? (
              <View style={styles.info}>
                <Dot color={colors.success} />
                <Text style={styles.infoText}>{info}</Text>
              </View>
            ) : null}
            {error ? <ErrorText>{error}</ErrorText> : null}
          </View>

          <View style={styles.connection}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: editServer }}
              onPress={() => setEditServer((open) => !open)}
              style={styles.connectionHead}
            >
              <Dot color={config ? colors.success : colors.textFaint} />
              <Text style={styles.connectionLabel}>CONNECTION</Text>
              <Text style={styles.connectionUrl} numberOfLines={1}>
                {config?.url.replace(/^https?:\/\//, "") ?? "not set"}
              </Text>
              <Icon name={editServer ? "chevron-up" : "chevron-down"} size={14} color={colors.textMuted} />
            </Pressable>
            {editServer ? (
              <View style={styles.connectionBody}>
                <ConnectionForm
                  initial={config}
                  onSave={async (next) => {
                    await setConnection(next);
                    setEditServer(false);
                  }}
                  {...(config ? { onCancel: () => setEditServer(false) } : {})}
                />
              </View>
            ) : null}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { flexGrow: 1, padding: space.xl, paddingTop: 56, gap: space.xxl },
  brand: { gap: 6 },
  mark: {
    width: 32,
    height: 32,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.input,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: space.md,
  },
  title: { fontSize: 28, fontWeight: "700", letterSpacing: -0.5, color: colors.text },
  tagline: { fontSize: 14, lineHeight: 20, color: colors.textMuted },
  form: { gap: space.md },
  primary: { minHeight: touchLarge, marginTop: space.xs },
  info: { flexDirection: "row", alignItems: "center", gap: 8 },
  infoText: { fontSize: 13, color: colors.textSoft },
  connection: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, backgroundColor: colors.surface, overflow: "hidden" },
  connectionHead: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44, paddingHorizontal: space.md },
  connectionLabel: { fontFamily: monoFamily, fontSize: 10.5, letterSpacing: 1, color: colors.textFaint },
  connectionUrl: { flex: 1, fontFamily: monoFamily, fontSize: 11.5, color: colors.textMuted, textAlign: "right" },
  connectionBody: { padding: space.md, borderTopWidth: 1, borderTopColor: colors.border },
});
