import { useState } from "react";
import { View } from "react-native";
import { normalizeConnection, type ConnectionConfig } from "../lib/config";
import { space } from "../theme";
import { Button, ErrorText, Field } from "./ui";

/** Supabase URL + anon key, stored in SecureStore; switching servers needs no rebuild. */
export function ConnectionForm({
  initial,
  onSave,
  onCancel,
}: {
  initial: ConnectionConfig | null;
  onSave: (config: ConnectionConfig) => Promise<void>;
  onCancel?: () => void;
}) {
  const [url, setUrl] = useState(initial?.url ?? "");
  const [anonKey, setAnonKey] = useState(initial?.anonKey ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const config = normalizeConnection({ url, anonKey });
    if (typeof config === "string") {
      setError(config);
      return;
    }
    setBusy(true);
    try {
      await onSave(config);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: space.md }}>
      <Field
        label="Supabase URL"
        value={url}
        onChangeText={setUrl}
        placeholder="https://cortex.example.ts.net:8443"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        mono
      />
      <Field label="Anon key" value={anonKey} onChangeText={setAnonKey} autoCapitalize="none" autoCorrect={false} secureTextEntry mono />
      {error ? <ErrorText>{error}</ErrorText> : null}
      <View style={{ flexDirection: "row", gap: space.sm }}>
        {onCancel ? <Button label="Cancel" variant="ghost" style={{ flex: 1 }} onPress={onCancel} /> : null}
        <Button label="Save server" variant="primary" style={{ flex: 1 }} busy={busy} onPress={() => void submit()} />
      </View>
    </View>
  );
}
