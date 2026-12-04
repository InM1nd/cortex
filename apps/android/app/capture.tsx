import { Redirect, useLocalSearchParams } from "expo-router";

/** `cortex://capture?mode=voice|text` and `?share=1` land on the Capture tab with the same params. */
export default function CaptureLink() {
  const { mode, share } = useLocalSearchParams<{ mode?: string; share?: string }>();
  return <Redirect href={{ pathname: "/", params: { mode: mode ?? "", share: share ?? "" } }} />;
}
