import { TriageResultSchema } from "../schemas.ts";
import type { TriageEffort, TriageProvider, TriageResult } from "../schemas.ts";

export interface TriageInput {
  system: string;
  prompt: string;
  model: string;
  effort: TriageEffort;
}

export interface LlmAdapter {
  readonly provider: TriageProvider;
  triage(input: TriageInput): Promise<TriageResult>;
}

export interface TranscribeInput {
  audio: Uint8Array<ArrayBuffer>;
  mimeType: string;
  model: string;
  /** Project titles and frequent tags, so names and jargon are spelled the user's way. */
  vocabulary: readonly string[];
  /** Label turns as `Speaker 1:` …; off means one person dictating. */
  multiSpeaker: boolean;
}

export interface ExtractFileInput {
  data: Uint8Array<ArrayBuffer>;
  mimeType: string;
  filename: string;
  model: string;
}

export interface ExtractedFile {
  summary: string;
  extracted_text: string;
}

export type EmbedTaskType = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY";

export interface Transcriber {
  transcribeAudio(input: TranscribeInput): Promise<string>;
}

export interface Embedder {
  embedText(text: string, options?: { taskType?: EmbedTaskType; model?: string }): Promise<number[]>;
}

export interface FileExtractor {
  extractFileContent(input: ExtractFileInput): Promise<ExtractedFile>;
}

/** The model answered, but not with a usable result. */
export class LlmOutputError extends Error {
  override readonly name = "LlmOutputError";
}

export function parseTriagePayload(provider: TriageProvider, payload: unknown): TriageResult {
  const parsed = TriageResultSchema.safeParse(payload);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new LlmOutputError(`${provider} triage output failed validation: ${issues}`);
  }
  return parsed.data;
}

export function parseJsonText(provider: TriageProvider, text: string | null | undefined): unknown {
  if (!text) throw new LlmOutputError(`${provider} returned no content`);
  try {
    return JSON.parse(text);
  } catch {
    throw new LlmOutputError(`${provider} returned invalid JSON`);
  }
}

export const TRIAGE_TOOL_NAME = "submit_triage";
