import { useState } from "react";
import { Text, View } from "react-native";
import { plural } from "../labels";
import { useApp } from "../state/app";
import { makeStyles, useTheme } from "../state/uiStyle";
import { monoFamily, radius, space } from "../theme";
import { Button, Dot, Icon } from "./ui";

/** Compact Console strip, shown only when offline or something is queued; hidden otherwise. */
export function OutboxBanner() {
  const { outbox, online, syncing, engine, syncNow } = useApp();
  const [busy, setBusy] = useState(false);
  const { colors } = useTheme();
  const styles = useStyles();
  const failed = outbox.filter((item) => item.state === "failed").length;
  const queued = outbox.length - failed;
  if (online && outbox.length === 0) return null;

  const parts: string[] = [];
  if (!online) parts.push("Offline");
  else if (syncing) parts.push("Syncing…");
  if (queued > 0) parts.push(`${queued} queued`);
  if (failed > 0) parts.push(`${failed} failed`);
  const lastError = outbox.find((item) => item.last_error)?.last_error;

  const tone =
    failed > 0
      ? { bg: colors.dangerSurface, fg: colors.danger }
      : !online || !syncing
        ? { bg: colors.warningSurface, fg: colors.warning }
        : { bg: colors.surfaceRaised, fg: colors.textSoft };

  return (
    <View style={[styles.banner, { backgroundColor: tone.bg }]} accessibilityLiveRegion="polite">
      {failed > 0 ? (
        <Icon name="alert-triangle" size={14} color={tone.fg} />
      ) : !online ? (
        <Icon name="cloud-off" size={14} color={tone.fg} />
      ) : (
        <Dot color={colors.warning} />
      )}
      <View style={{ flex: 1 }}>
        <Text style={[styles.title, { color: tone.fg }]}>{parts.join(" · ") || "Offline"}</Text>
        {lastError ? (
          <Text style={styles.detail} numberOfLines={1}>
            {lastError}
          </Text>
        ) : !online && queued > 0 ? (
          <Text style={styles.detail} numberOfLines={1}>
            {plural(queued, "capture")} will send when you're back online
          </Text>
        ) : null}
      </View>
      {outbox.length > 0 ? (
        <Button
          size="sm"
          label={failed > 0 ? "Retry" : "Sync"}
          icon="refresh-cw"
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

const useStyles = makeStyles((colors) => ({
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: space.sm,
    paddingLeft: space.md,
    paddingRight: space.sm,
    borderRadius: radius.sm,
    minHeight: 44,
  },
  title: { fontSize: 13, fontWeight: "600", fontFamily: monoFamily },
  detail: { color: colors.textMuted, fontSize: 12, marginTop: 1 },
}));
