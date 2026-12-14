-- =====================================================
-- Customize Tool 046 — render queue for Studio 3D (asked 2026-12-14; plan docs/plan/2026-12-14_studio-3d.md step 2).
--
--   ct_render_jobs   one Blender job for the render machine (next-pc-02, RTX 3060). The worker PULLS: it calls
--                    POST render-worker/claim (Bearer CT_RENDER_WORKER_TOKEN), which runs ct_claim_render_job below —
--                    the oldest pending job (or one whose lease ran out) is leased to it for lease_seconds. The machine
--                    being off just leaves jobs pending until it is back (chúa thượng 2026-12-14).
--   kind             template = a shot's Blender template (image + light + uv), rendered once per shot;
--                    apply / relight / video come in later steps.
--
-- Additive; run after 001–045. Re-runnable.
-- =====================================================

SET search_path TO flexiprint, public;

CREATE TABLE IF NOT EXISTS flexiprint.ct_render_jobs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid(),
  kind          TEXT NOT NULL CHECK (kind IN ('template', 'apply', 'video')),
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed', 'cancelled')),
  studio_id     UUID REFERENCES flexiprint.ct_studios(id) ON DELETE CASCADE,
  shot_id       UUID REFERENCES flexiprint.ct_studio_shots(id) ON DELETE CASCADE,
  input         JSONB NOT NULL DEFAULT '{}'::jsonb,
  result        JSONB NOT NULL DEFAULT '{}'::jsonb,
  error         TEXT,
  log           TEXT,
  attempts      INT NOT NULL DEFAULT 0,
  max_attempts  INT NOT NULL DEFAULT 3,
  worker        TEXT,
  lease_until   TIMESTAMPTZ,
  started_at    TIMESTAMPTZ,
  finished_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ct_render_jobs_queue ON flexiprint.ct_render_jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_ct_render_jobs_shot ON flexiprint.ct_render_jobs(shot_id, created_at DESC);

DROP TRIGGER IF EXISTS ct_render_jobs_touch ON flexiprint.ct_render_jobs;
CREATE TRIGGER ct_render_jobs_touch BEFORE UPDATE ON flexiprint.ct_render_jobs
  FOR EACH ROW EXECUTE FUNCTION flexiprint.ct_touch_updated_at();

ALTER TABLE flexiprint.ct_render_jobs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ct_render_jobs_read" ON flexiprint.ct_render_jobs;
CREATE POLICY "ct_render_jobs_read" ON flexiprint.ct_render_jobs FOR SELECT TO authenticated USING (TRUE);
DROP POLICY IF EXISTS "ct_render_jobs_insert" ON flexiprint.ct_render_jobs;
CREATE POLICY "ct_render_jobs_insert" ON flexiprint.ct_render_jobs FOR INSERT TO authenticated WITH CHECK (TRUE);
DROP POLICY IF EXISTS "ct_render_jobs_update" ON flexiprint.ct_render_jobs;
CREATE POLICY "ct_render_jobs_update" ON flexiprint.ct_render_jobs FOR UPDATE TO authenticated USING (TRUE) WITH CHECK (TRUE);
GRANT SELECT, INSERT, UPDATE ON flexiprint.ct_render_jobs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON flexiprint.ct_render_jobs TO service_role;

-- The worker's claim: one job, atomically (SKIP LOCKED: two workers never get the same one). A running job whose lease
-- ran out (worker died) is taken again while attempts are left; out of attempts → failed.
CREATE OR REPLACE FUNCTION flexiprint.ct_claim_render_job(p_worker TEXT, p_kinds TEXT[], p_lease_seconds INT)
RETURNS SETOF flexiprint.ct_render_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = flexiprint, public AS $$
DECLARE
  picked UUID;
BEGIN
  UPDATE flexiprint.ct_render_jobs
     SET status = 'failed', error = COALESCE(error, 'Máy dựng mất liên lạc quá số lần thử'), finished_at = NOW(), lease_until = NULL
   WHERE status = 'running' AND lease_until < NOW() AND attempts >= max_attempts;

  SELECT id INTO picked FROM flexiprint.ct_render_jobs
   WHERE kind = ANY(p_kinds)
     AND (status = 'pending' OR (status = 'running' AND lease_until < NOW() AND attempts < max_attempts))
   ORDER BY created_at
   LIMIT 1
   FOR UPDATE SKIP LOCKED;
  IF picked IS NULL THEN RETURN; END IF;

  RETURN QUERY
  UPDATE flexiprint.ct_render_jobs
     SET status = 'running', worker = p_worker, attempts = attempts + 1,
         lease_until = NOW() + make_interval(secs => GREATEST(p_lease_seconds, 60)),
         started_at = COALESCE(started_at, NOW()), error = NULL
   WHERE id = picked
  RETURNING *;
END $$;
REVOKE ALL ON FUNCTION flexiprint.ct_claim_render_job(TEXT, TEXT[], INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION flexiprint.ct_claim_render_job(TEXT, TEXT[], INT) TO service_role;

NOTIFY pgrst, 'reload schema';
