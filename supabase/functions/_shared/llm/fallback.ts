import { DEFAULT_SETTINGS } from "../schemas.ts";
import type { TriageProvider } from "../schemas.ts";
import { errorMessage } from "../supabase.ts";
import { ANTHROPIC_MAX_FILE_BYTES } from "./anthropic.ts";
import type { AnthropicAdapter } from "./anthropic.ts";
import type { GeminiAdapter } from "./gemini.ts";
import type { OpenAIAdapter } from "./openai.ts";
import { LlmOutputError } from "./types.ts";
import type { FileExtractor, LlmAdapter, Transcriber } from "./types.ts";

/**
 * Tried after the model from settings. gemini-3.6-flash is left out on purpose: the default
 * gemini-3.5-flash is already routed to it, so it would be the same overloaded model.
 */
export const GEMINI_FALLBACK_MODELS = ["gemini-3.5-flash-lite", "gemini-3.8-flash"] as const;
export const ANTHROPIC_FALLBACK_MODEL = DEFAULT_SETTINGS.triage_model;
export const OPENAI_FALLBACK_MODEL = "gpt-6.1-terra";
/** whisper-1 and gpt-4o(-mini)-transcribe shut down on 2027-02-26; this is their replacement. */
export const OPENAI_TRANSCRIBE_MODEL = "gpt-transcribe";

/** Configured providers; null when the API key is missing. */
export interface LlmProviders {
  gemini: GeminiAdapter | null;
  anthropic: AnthropicAdapter | null;
  openai: OpenAIAdapter | null;
}

export interface Attempt<T> {
  provider: TriageProvider;
  model: string;
  run(): Promise<T>;
}

const OVERLOAD_STATUS = new Set([408, 429, 500, 502, 503, 504, 529]);
const OVERLOAD_TEXT = /UNAVAILABLE|RESOURCE_EXHAUSTED|[Oo]verloaded|[Hh]igh demand/;

/** Worth asking another model: the provider is busy, not the request wrong. */
export function isOverloadError(error: unknown): boolean {
  if (error instanceof LlmOutputError) return false;
  const status = (error as { status?: unknown } | null | undefined)?.status;
  if (typeof status === "number") return OVERLOAD_STATUS.has(status);
  return OVERLOAD_TEXT.test(error instanceof Error ? error.message : String(error));
}

/**
 * Runs the attempts in order until one answers. Only an overload moves on to the next one; when none
 * answers, the first error is thrown, because it is about the model the user chose.
 */
export async function withFallback<T>(label: string, attempts: readonly Attempt<T>[]): Promise<T> {
  const name = (attempt: Attempt<T>) => `${attempt.provider}/${attempt.model}`;
  const chain = attempts.filter((a, i) => attempts.findIndex((b) => name(b) === name(a)) === i);
  let first: unknown = new Error(`${label}: no model to call`);
  for (const [index, attempt] of chain.entries()) {
    try {
      const result = await attempt.run();
      if (index > 0) console.warn(`${label}: answered by fallback model ${name(attempt)}`);
      return result;
    } catch (error) {
      if (index === 0) first = error;
      const more = isOverloadError(error) && index + 1 < chain.length;
      console.warn(
        `${label}: ${name(attempt)} failed, ${more ? "trying the next model" : "giving up"}:`,
        errorMessage(error),
      );
      if (!more) break;
    }
  }
  throw first;
}

function geminiAttempts<T>(models: readonly string[], run: (model: string) => Promise<T>): Attempt<T>[] {
  return models.map((model) => ({ provider: "gemini", model, run: () => run(model) }));
}

/** Gemini models, then OpenAI. Anthropic is not here: Claude models do not take audio. */
export function fallbackTranscriber({ gemini, openai }: LlmProviders): Transcriber | null {
  if (!gemini) return null;
  return {
    async transcribeAudio(input) {
      const media = gemini.openMedia(input.audio, input.mimeType);
      try {
        const attempts = geminiAttempts(
          [input.model, ...GEMINI_FALLBACK_MODELS],
          (model) => gemini.transcribeAudio({ ...input, model }, media),
        );
        if (openai) {
          const model = OPENAI_TRANSCRIBE_MODEL;
          attempts.push({
            provider: "openai",
            model,
            run: () => openai.transcribeAudio({ ...input, model }),
          });
        }
        return await withFallback("transcribe", attempts);
      } finally {
        await media.release();
      }
    },
  };
}

// HEIC/HEIF are read by Gemini only.
const PAID_FILE_MIME = /^(application\/pdf|image\/(png|jpeg|webp|gif))$/;

/** PDFs and images: Gemini models, then Claude, then OpenAI. */
export function fallbackExtractor({ gemini, anthropic, openai }: LlmProviders): FileExtractor | null {
  if (!gemini) return null;
  return {
    async extractFileContent(input) {
      const mimeType = input.mimeType.toLowerCase().split(";")[0]!.trim();
      const media = gemini.openMedia(input.data, input.mimeType);
      try {
        const attempts = geminiAttempts(
          [input.model, ...GEMINI_FALLBACK_MODELS],
          (model) => gemini.extractFileContent({ ...input, model }, media),
        );
        const paid = PAID_FILE_MIME.test(mimeType);
        if (anthropic && paid && input.data.byteLength <= ANTHROPIC_MAX_FILE_BYTES) {
          const model = ANTHROPIC_FALLBACK_MODEL;
          attempts.push({
            provider: "anthropic",
            model,
            run: () => anthropic.extractFileContent({ ...input, mimeType, model }),
          });
        }
        if (openai && paid) {
          const model = OPENAI_FALLBACK_MODEL;
          attempts.push({
            provider: "openai",
            model,
            run: () => openai.extractFileContent({ ...input, mimeType, model }),
          });
        }
        return await withFallback("extract", attempts);
      } finally {
        await media.release();
      }
    },
  };
}

/** The provider from settings, then Gemini, then the paid providers that were not the first choice. */
export function fallbackLlm(providers: LlmProviders): (provider: TriageProvider) => LlmAdapter {
  return (provider) => {
    const primary = providers[provider];
    if (!primary) throw new Error(`${provider.toUpperCase()}_API_KEY is not configured`);
    return {
      provider,
      triage(input) {
        const attempt = (adapter: LlmAdapter, model: string) => ({
          provider: adapter.provider,
          model,
          run: () => adapter.triage({ ...input, model }),
        });
        const { gemini, anthropic, openai } = providers;
        const attempts = [attempt(primary, input.model)];
        if (gemini) attempts.push(...GEMINI_FALLBACK_MODELS.map((model) => attempt(gemini, model)));
        if (anthropic && anthropic !== primary) attempts.push(attempt(anthropic, ANTHROPIC_FALLBACK_MODEL));
        if (openai && openai !== primary) attempts.push(attempt(openai, OPENAI_FALLBACK_MODEL));
        return withFallback("triage", attempts);
      },
    };
  };
}
