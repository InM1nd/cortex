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
      setError("Сначала укажите сервер");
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
      else setInfo("Аккаунт создан. Подтвердите почту и войдите.");
    });

  const sendCode = () =>
    run("send", async () => {
      const { error: authError } = await client!.auth.signInWithOtp({ email: cleanEmail, options: { shouldCreateUser: true } });
      if (authError) throw authError;
      setCodeSent(true);
      setInfo("Код отправлен на почту");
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
          <Text style={font.small}>Второй мозг: голос, текст и файлы → заметки и задачи</Text>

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
                Сервер: {config?.url}
              </Text>
              <Button label="Изменить" variant="ghost" onPress={() => setEditServer(true)} />
            </View>
          )}

          <Segmented
            options={[
              { value: "password", label: "Пароль" },
              { value: "otp", label: "Код на почту" },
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
              <Field label="Пароль" value={password} onChangeText={setPassword} secureTextEntry autoComplete="password" />
              <Button label="Войти" variant="primary" busy={busy === "signin"} disabled={!cleanEmail || !password} onPress={() => void signIn()} />
              <Button label="Создать аккаунт" busy={busy === "signup"} disabled={!cleanEmail || password.length < 6} onPress={() => void signUp()} />
            </>
          ) : (
            <>
              {codeSent ? (
                <Field label="Код из письма" value={code} onChangeText={setCode} keyboardType="number-pad" autoComplete="one-time-code" />
              ) : null}
              {codeSent ? (
                <Button label="Подтвердить" variant="primary" busy={busy === "verify"} disabled={code.trim().length < 6} onPress={() => void verifyCode()} />
              ) : null}
              <Button
                label={codeSent ? "Отправить ещё раз" : "Получить код"}
                variant={codeSent ? "secondary" : "primary"}
                busy={busy === "send"}
                disabled={!cleanEmail}
                onPress={() => void sendCode()}
              />
              <Text style={font.small}>Код работает, если на сервере настроен SMTP (Supabase Cloud). Для домашнего сервера — вход по паролю.</Text>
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
