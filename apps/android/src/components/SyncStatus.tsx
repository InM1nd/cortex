import { useRouter } from "expo-router";
import { Pressable, Text } from "react-native";
import { useApp } from "../state/app";
import { makeStyles, useTheme } from "../state/uiStyle";
import { monoFamily, radius } from "../theme";
import { Dot } from "./ui";

type Status = { label: string; color: string; retry: boolean };

/** Header pill: live outbox/network state. Tap retries what is waiting, otherwise opens Settings. */
export function SyncStatus() {
  const { outbox, online, syncing, engine, syncNow } = useApp();
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useStyles();
  const failed = outbox.filter((item) => item.state === "failed").length;
  const queued = outbox.length - failed;

  const status: Status =
    failed > 0
      ? { label: "failed", color: colors.danger, retry: online }
      : !online
        ? { label: "offline", color: colors.textFaint, retry: false }
        : syncing
          ? { label: "syncing", color: colors.warning, retry: false }
          : queued > 0
            ? { label: `${queued} queued`, color: colors.warning, retry: true }
            : { label: "synced", color: colors.success, retry: false };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Sync status: ${status.label}`}
      hitSlop={8}
      onPress={() => {
        if (status.retry) void engine.retryFailed().then(syncNow);
        else router.navigate("/settings");
      }}
      style={({ pressed }) => [styles.pill, pressed && { backgroundColor: colors.overlay }]}
    >
      <Dot color={status.color} />
      <Text style={[styles.label, status.label === "offline" && { color: colors.textMuted }]}>{status.label}</Text>
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => ({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 26,
    paddingHorizontal: 10,
    marginRight: 12,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
  },
  label: { fontFamily: monoFamily, fontSize: 11, color: colors.chromeMuted },
}));
