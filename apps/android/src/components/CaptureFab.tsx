import { Feather } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { useApp } from "../state/app";
import { makeStyles, useTheme } from "../state/uiStyle";
import { monoFamily } from "../theme";

/** List padding so the last card's buttons clear the `+` button. */
export const FAB_CLEARANCE = 84;

/** Floating `+` on Inbox, Notes and Projects: tap opens Capture, long press starts a voice note. `bottom` lifts it over a pinned strip. */
export function CaptureFab({ bottom = 16 }: { bottom?: number }) {
  const router = useRouter();
  const { outbox } = useApp();
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="New capture"
      accessibilityHint="Long press for voice recording"
      onPress={() => router.push("/capture")}
      onLongPress={() => router.push("/capture?mode=voice")}
      delayLongPress={350}
      style={({ pressed }) => [styles.fab, { bottom }, pressed && { opacity: 0.85, transform: [{ scale: 0.96 }] }]}
    >
      <Feather name="plus" size={22} color={colors.accentText} />
      {outbox.length > 0 ? (
        <View style={styles.badge} accessibilityLabel={`${outbox.length} queued`}>
          <Text style={styles.badgeText}>{outbox.length > 9 ? "9+" : outbox.length}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => ({
  fab: {
    position: "absolute",
    right: 16,
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
    boxShadow: "0 6px 18px rgba(0,0,0,0.28)",
  },
  badge: {
    position: "absolute",
    top: -5,
    right: -5,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: colors.bg,
    backgroundColor: colors.text,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { fontFamily: monoFamily, fontSize: 9.5, fontWeight: "700", color: colors.bg },
}));
