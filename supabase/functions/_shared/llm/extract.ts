import { z } from "npm:zod@4.6.7";
import type { TriageProvider } from "../schemas.ts";
import { LlmOutputError, parseJsonText } from "./types.ts";
import type { ExtractedFile } from "./types.ts";

export const MAX_EXTRACTED_CHARS = 100_000;

const ExtractedFileSchema = z.object({ summary: z.string(), extracted_text: z.string() });

/** Same dialect rules as TRIAGE_JSON_SCHEMA: every provider takes it as is. */
export const EXTRACT_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "extracted_text"],
  properties: {
    summary: { type: "string", description: "One or two sentences, in the document's language." },
    extracted_text: { type: "string", description: "All readable text, in reading order, as Markdown." },
  },
} as const;

export function extractPrompt(filename: string): string {
  return `Extract the content of "${filename}". Keep the original language. ` +
    "Return a short summary and all readable text as Markdown.";
}

export function parseExtractedFile(provider: TriageProvider, text: string | null | undefined): ExtractedFile {
  const parsed = ExtractedFileSchema.safeParse(parseJsonText(provider, text));
  if (!parsed.success) throw new LlmOutputError(`${provider} file extraction failed validation`);
  return {
    summary: parsed.data.summary.trim().slice(0, 500),
    extracted_text: parsed.data.extracted_text.slice(0, MAX_EXTRACTED_CHARS),
  };
}
