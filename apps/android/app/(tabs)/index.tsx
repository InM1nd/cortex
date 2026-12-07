import { Redirect, useLocalSearchParams } from "expo-router";

/** `/` lands on Inbox; legacy `/?mode=voice|text` and `/?share=1` links forward to Capture. */
export default function IndexRedirect() {
  const { mode, share } = useLocalSearchParams<{ mode?: string; share?: string }>();
  if (share === "1") return <Redirect href="/capture?share=1" />;
  if (mode === "voice" || mode === "text") return <Redirect href={`/capture?mode=${mode}`} />;
  return <Redirect href="/inbox" />;
}
