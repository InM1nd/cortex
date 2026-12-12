import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { plural } from "../labels";
import type { AndroidReviewJob } from "../lib/reviewQueue";
import { makeStyles, useTheme } from "../state/uiStyle";
import { useWorkspace } from "../state/workspace";
import { monoFamily, radius, space } from "../theme";
import { Dot, Icon } from "./ui";

const DECISION_LABEL: Record<AndroidReviewJob["decision"]["kind"], string> = {
  accept: "Keep",
  discard: "Dismiss",
  requeue: "Try again",
};

/** Review decisions saved on the phone while the server was unreachable; they go out on their own. */
export function ReviewQueueBanner() {
  const { reviewJobs, retryReview, dropReview } = useWorkspace();
  const [open, setOpen] = useState(false);
  const { colors } = useTheme();
  const styles = useStyles();
  if (reviewJobs.length === 0) return null;

  const refused = reviewJobs.filter((job) => job.error !== null).length;
  const waiting = reviewJobs.length - refused;
  const tone = refused > 0 ? { bg: colors.dangerSurface, fg: colors.danger } : { bg: colors.warningSurface, fg: colors.warning };
  const summary = [waiting > 0 && `${plural(waiting, "decision")} waiting for the server`, refused > 0 && `${refused} not saved`]
    .filter(Boolean)
    .join(" · ");

  return (
    <View style={[styles.banner, { backgroundColor: tone.bg }]} accessibilityLiveRegion="polite">
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open || refused > 0 }} onPress={() => setOpen((v) => !v)} style={styles.head}>
        {refused > 0 ? <Icon name="alert-triangle" size={14} color={tone.fg} /> : <Dot color={colors.warning} />}
        <Text style={[styles.title, { color: tone.fg }]}>{summary}</Text>
        <Icon name={open || refused > 0 ? "chevron-up" : "chevron-down"} size={14} color={tone.fg} />
      </Pressable>
      {open || refused > 0
        ? reviewJobs.map((job) => (
            <View key={job.captureId} style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.job} numberOfLines={1}>
                  <Text style={{ fontWeight: "600" }}>{DECISION_LABEL[job.decision.kind]}</Text> {job.title}
                </Text>
                {job.error ? <Text style={[styles.detail, { color: colors.danger }]}>{job.error}</Text> : null}
              </View>
              {job.error ? (
                <Pressable accessibilityRole="button" hitSlop={8} onPress={() => void retryReview(job.captureId)}>
                  <Text style={styles.action}>Retry</Text>
                </Pressable>
              ) : null}
              <Pressable accessibilityRole="button" accessibilityHint="Forget this decision; the capture comes back to Review" hitSlop={8} onPress={() => void dropReview(job.captureId)}>
                <Text style={styles.action}>Undo</Text>
              </Pressable>
            </View>
          ))
        : null}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  banner: { borderRadius: radius.sm, paddingVertical: space.sm, paddingHorizontal: space.md, gap: space.sm },
  head: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 28 },
  title: { flex: 1, fontSize: 13, fontWeight: "600", fontFamily: monoFamily },
  row: { flexDirection: "row", alignItems: "flex-start", gap: space.md },
  job: { color: colors.text, fontSize: 13 },
  detail: { color: colors.textMuted, fontSize: 12, marginTop: 1 },
  action: { color: colors.accent, fontSize: 13, fontWeight: "600" },
}));
