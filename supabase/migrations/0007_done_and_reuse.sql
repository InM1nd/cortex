-- Completed-note lifecycle. A note whose Tandem card finishes becomes `done` (kept as project
-- history, out of the default feed and agent search), and `reuse_status` records whether the work
-- produced a reusable artifact. Idempotent: safe to re-run.
--   * notes.status gains 'done'
--   * notes.reuse_status: NULL (never assessed) | 'unassessed' | 'proven' | 'none'
--   * a completed/done board card marks its note done; a cancelled card leaves the note alone
--   * search_notes keeps its ARRAY['active', 'proposed'] default, so done notes stay out of agent
--     search unless a caller asks for them

SET search_path = public, extensions;

-- ---------------------------------------------------------------------------
-- notes.status: add 'done'
-- ---------------------------------------------------------------------------
-- The inline CHECK from 0001 is auto-named; drop every status CHECK on notes, whatever its name.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.notes'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%status%'
      AND pg_get_constraintdef(oid) NOT LIKE '%reuse_status%'
  LOOP
    EXECUTE format('ALTER TABLE public.notes DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.notes ADD CONSTRAINT notes_status_check
  CHECK (status IN ('inbox', 'proposed', 'draft', 'active', 'done', 'archived'));

-- ---------------------------------------------------------------------------
-- notes.reuse_status
-- ---------------------------------------------------------------------------
ALTER TABLE public.notes ADD COLUMN IF NOT EXISTS reuse_status text
  CHECK (reuse_status IN ('unassessed', 'proven', 'none'));

-- Same as 0001, plus reuse_status in the user-visible change set that bumps version/updated_at.
CREATE OR REPLACE FUNCTION public.cortex_notes_before_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
  v_hash text := encode(digest(NEW.title || E'\n' || NEW.summary || E'\n' || NEW.body_md, 'sha256'), 'hex');
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.version := 1;
    NEW.content_hash := coalesce(NEW.content_hash, v_hash);
    RETURN NEW;
  END IF;

  IF (NEW.title, NEW.summary, NEW.body_md) IS DISTINCT FROM (OLD.title, OLD.summary, OLD.body_md) THEN
    IF NEW.content_hash IS NOT DISTINCT FROM OLD.content_hash THEN
      NEW.content_hash := v_hash;
    END IF;
    IF NEW.embedding IS NOT DISTINCT FROM OLD.embedding THEN
      NEW.embedding := NULL;
    END IF;
  END IF;

  IF (NEW.project_key, NEW.slug, NEW.type, NEW.title, NEW.summary, NEW.body_md, NEW.tags,
      NEW.status, NEW.source, NEW.stale, NEW.dedupe_key, NEW.reuse_status)
     IS DISTINCT FROM
     (OLD.project_key, OLD.slug, OLD.type, OLD.title, OLD.summary, OLD.body_md, OLD.tags,
      OLD.status, OLD.source, OLD.stale, OLD.dedupe_key, OLD.reuse_status) THEN
    NEW.version := OLD.version + 1;
    NEW.updated_at := now();
  ELSE
    NEW.version := OLD.version;
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Board card finished -> note done
-- ---------------------------------------------------------------------------
-- SECURITY INVOKER: the writer of the promotion row (its owner, or service_role) updates the note,
-- and the owner_id filter keeps it on the promotion owner's note either way.
CREATE OR REPLACE FUNCTION public.cortex_sync_note_on_promotion_done()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Ignore no-op re-writes (e.g. Tandem re-syncing completed cards after restart) so a reopened note stays active.
  IF TG_OP = 'UPDATE' AND OLD.card_status IS NOT DISTINCT FROM NEW.card_status THEN
    RETURN NULL;
  END IF;
  UPDATE public.notes
     SET status = 'done',
         reuse_status = coalesce(reuse_status, 'unassessed')
   WHERE owner_id = NEW.owner_id
     AND id = NEW.note_id
     AND (status NOT IN ('archived', 'done') OR (status = 'done' AND reuse_status IS NULL));
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS promotions_sync_note_done ON public.promotions;
CREATE TRIGGER promotions_sync_note_done AFTER INSERT OR UPDATE OF card_status ON public.promotions
  FOR EACH ROW WHEN (NEW.card_status IN ('completed', 'done'))
  EXECUTE FUNCTION public.cortex_sync_note_on_promotion_done();

REVOKE ALL ON FUNCTION public.cortex_sync_note_on_promotion_done() FROM PUBLIC, anon;
