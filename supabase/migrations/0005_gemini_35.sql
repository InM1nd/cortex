-- gemini-2.5-flash is closed to new API keys (404 "no longer available to new users"): move
-- transcription defaults and any settings still pointing at it to gemini-3.5-flash. Idempotent.
ALTER TABLE public.settings ALTER COLUMN transcribe_model SET DEFAULT 'gemini-3.5-flash';
UPDATE public.settings SET transcribe_model = 'gemini-3.5-flash' WHERE transcribe_model = 'gemini-2.5-flash';
UPDATE public.settings SET triage_model = 'gemini-3.5-flash' WHERE triage_model = 'gemini-2.5-flash';
