// Dependency-free: imported by the Deno functions and bundled into workers/transcribe-proxy.

/** The default transcription model, also used by the cloud proxy. */
export const TRANSCRIBE_MODEL = "gemini-3.5-flash";

export function transcribePrompt(vocabulary: readonly string[], multiSpeaker: boolean): string {
  const speakers = multiSpeaker
    ? "When more than one person speaks, start each turn on a new line with a label like `Speaker 1:` " +
      "(use a name instead once the speakers say it). "
    : "It is one person dictating: no speaker labels. ";
  const terms = vocabulary.length > 0
    ? `\nNames and terms that may occur, spelled as the speaker writes them: ${vocabulary.join(", ")}.`
    : "";
  return "Transcribe this recording as clean text. The speaker may mix Russian and English: keep every " +
    "word in the language it was spoken, do not translate, summarize or add commentary. " +
    "Leave out filler sounds (э, эм, ну-у, uh, um), stutters and false starts; keep everything else. " +
    "Use punctuation and paragraphs. " + speakers + "Output only the transcript." + terms;
}

/**
 * Transcription needs no reasoning: on gemini-3.5-flash default thinking spent ~400 thought tokens and
 * tripled latency (3 s vs 1.1 s for a 20 s memo) with the same transcript. 2.5-pro can't turn it off.
 */
export function transcribeThinking(
  model: string,
): { thinkingLevel: "MINIMAL" | "LOW" } | { thinkingBudget: 0 } | undefined {
  if (model.startsWith("gemini-2.5")) return model.includes("flash") ? { thinkingBudget: 0 } : undefined;
  // MINIMAL exists only on the older Flash models: gemini-3.8-flash answers it with an error, and
  // gemini-3.7-flash is routed there. LOW also used 0 thought tokens in the benchmark.
  return { thinkingLevel: /^gemini-3\.[1-6]-flash/.test(model) ? "MINIMAL" : "LOW" };
}
