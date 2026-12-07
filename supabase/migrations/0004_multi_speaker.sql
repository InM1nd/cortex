-- Speaker labels in transcripts. Off by default: most captures are one person dictating.
ALTER TABLE public.settings ADD COLUMN IF NOT EXISTS multi_speaker boolean NOT NULL DEFAULT false;
