import { Redirect } from "expo-router";
import { useState } from "react";
import { KeyboardAvoidingView, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ConnectionForm } from "../src/components/ConnectionForm";
import { Button, ErrorText, Field, Segmented } from "../src/components/ui";
import { errorMessage } from "../src/lib/outboxSync";
import { ensureUserDefaults } from "../src/lib/supabase";
import { useApp } from "../src/state/app";
import { colors, font, space } from "../src/theme";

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
          <Text style={[font.title, { fontSize: 30 }]}>Cortex</Text>
          <Text style={font.small}>Second brain: voice, text and files → notes and tasks</Text>

          {editServer ? (
            <ConnectionForm
              initial={config}
              onSave={async (next) => {
                await setConnection(next);
                setEditServer(false);
              }}
              {...(config ? { onCancel: () => setEditServer(false) } : {})}
            />
          ) : (
            <View style={styles.server}>
              <Text style={[font.small, { flex: 1 }]} numberOfLines={1}>
                Server: {config?.url}
              </Text>
              <Button label="Change" variant="ghost" onPress={() => setEditServer(true)} />
            </View>
          )}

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
          />

          {mode === "password" ? (
            <>
              <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="password" />
              <Button label="Sign in" variant="primary" busy={busy === "signin"} disabled={!cleanEmail || !password} onPress={() => void signIn()} />
              <Button label="Create account" busy={busy === "signup"} disabled={!cleanEmail || password.length < 6} onPress={() => void signUp()} />
            </>
          ) : (
            <>
              {codeSent ? (
                <Field label="Code from email" value={code} onChangeText={setCode} keyboardType="number-pad" autoComplete="one-time-code" />
              ) : null}
              {codeSent ? (
                <Button label="Verify" variant="primary" busy={busy === "verify"} disabled={code.trim().length < 6} onPress={() => void verifyCode()} />
              ) : null}
              <Button
                label={codeSent ? "Send again" : "Get code"}
                variant={codeSent ? "secondary" : "primary"}
                busy={busy === "send"}
                disabled={!cleanEmail}
                onPress={() => void sendCode()}
              />
              <Text style={font.small}>Email codes work when the server has SMTP configured (Supabase Cloud). For a home server, sign in with a password.</Text>
            </>
          )}
          {info ? <Text style={{ color: colors.success }}>{info}</Text> : null}
          {error ? <ErrorText>{error}</ErrorText> : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.xl, gap: space.md },
  server: { flexDirection: "row", alignItems: "center", gap: space.sm },
});
