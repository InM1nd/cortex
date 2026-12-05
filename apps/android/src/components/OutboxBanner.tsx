import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useApp } from "../state/app";
import { colors, radius, space } from "../theme";
import { Button } from "./ui";

/** Shown only when offline or something is queued; hidden otherwise. */
export function OutboxBanner() {
  const { outbox, online, syncing, engine, syncNow } = useApp();
  const [busy, setBusy] = useState(false);
  const failed = outbox.filter((item) => item.state === "failed").length;
  const queued = outbox.length - failed;
  if (online && outbox.length === 0) return null;

  const parts: string[] = [];
  if (!online) parts.push("Offline");
  else if (syncing) parts.push("Syncing…");
  if (queued > 0) parts.push(`${queued} queued`);
  if (failed > 0) parts.push(`${failed} failed`);
  const lastError = outbox.find((item) => item.last_error)?.last_error;

  return (
    <View style={[styles.banner, failed > 0 && { borderColor: colors.danger }]} accessibilityLiveRegion="polite">
      <View style={{ flex: 1 }}>
        <Text style={styles.title}>{parts.join(" · ") || "Offline"}</Text>
        {lastError ? <Text style={styles.detail} numberOfLines={1}>{lastError}</Text> : null}
      </View>
      {outbox.length > 0 ? (
        <Button
          label={failed > 0 ? "Retry" : "Sync"}
          busy={busy || syncing}
          onPress={() => {
            setBusy(true);
            void engine
              .retryFailed()
              .then(syncNow)
              .finally(() => setBusy(false));
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    padding: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.warning,
    backgroundColor: colors.surface,
  },
  title: { color: colors.text, fontSize: 15, fontWeight: "600" },
  detail: { color: colors.textMuted, fontSize: 13 },
});
