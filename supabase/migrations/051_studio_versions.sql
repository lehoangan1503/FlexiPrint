-- =====================================================
-- Customize Tool 051 — Studio 3D versions, uploaded .blend files, the studio agent (asked 2026-12-15: "Làm nền nạp
-- file + phiên bản trước, rồi agent trên next-pc-02"; contract with blender_mockup: its docs/standard/studio-agent.md).
--   ct_studio_versions  every build / upload / agent run of a studio = one version (n = 1, 2, …): its .blend, .glb,
--                       objects, blanket box, who, when, where from (source script | upload | agent), a note and for
--                       the agent its preview / summary / log / model / description (meta). Old files stay on R2.
--   ct_studios.version  the current version's n (0 = none yet). source = how the CURRENT .blend was made: script
--                       (studio_room.py from config, the old way) | upload | agent — upload/agent studios are worked by
--                       blender_mockup's studio_tpl.py on the .blend itself. print_object / print_material = the print
--                       face in an uploaded file (default blanket / front).
--   ct_studio_shots.renders  {"<n>": template files} — a shot keeps its template per version, so going back to a
--                       version whose render exists makes the shot ready again without rendering.
--   ct_render_jobs.kind + import (an uploaded .blend → .glb + objects) and design_studio (the agent builds / edits).
-- Additive; run after 050. Re-runnable.
-- =====================================================

SET search_path TO flexiprint, public;

CREATE TABLE IF NOT EXISTS flexiprint.ct_studio_versions (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  studio_id   UUID NOT NULL REFERENCES flexiprint.ct_studios(id) ON DELETE CASCADE,
  n           INT NOT NULL,
  source      TEXT NOT NULL DEFAULT 'script' CHECK (source IN ('script', 'upload', 'agent')),
  note        TEXT,
  user_id     UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  blend_url   TEXT,
  glb_url     TEXT,
  files_bytes JSONB NOT NULL DEFAULT '{}'::jsonb,
  objects     JSONB NOT NULL DEFAULT '[]'::jsonb,
  blanket     JSONB,
  meta        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (studio_id, n)
);
CREATE INDEX IF NOT EXISTS idx_ct_studio_versions_studio ON flexiprint.ct_studio_versions(studio_id, n DESC);

ALTER TABLE flexiprint.ct_studios ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 0;
ALTER TABLE flexiprint.ct_studios ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'script';
ALTER TABLE flexiprint.ct_studios ADD COLUMN IF NOT EXISTS print_object TEXT NOT NULL DEFAULT 'blanket';
ALTER TABLE flexiprint.ct_studios ADD COLUMN IF NOT EXISTS print_material TEXT NOT NULL DEFAULT 'front';
ALTER TABLE flexiprint.ct_studios DROP CONSTRAINT IF EXISTS ct_studios_source_check;
ALTER TABLE flexiprint.ct_studios ADD CONSTRAINT ct_studios_source_check CHECK (source IN ('script', 'upload', 'agent'));

ALTER TABLE flexiprint.ct_studio_shots ADD COLUMN IF NOT EXISTS renders JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE flexiprint.ct_render_jobs DROP CONSTRAINT IF EXISTS ct_render_jobs_kind_check;
ALTER TABLE flexiprint.ct_render_jobs ADD CONSTRAINT ct_render_jobs_kind_check CHECK (kind IN ('template', 'apply', 'video', 'scene', 'import', 'design_studio'));

-- The studios built before: their current files become version 1; ready shots keep their template under "1".
INSERT INTO flexiprint.ct_studio_versions (studio_id, n, source, note, user_id, blend_url, glb_url, files_bytes, objects, blanket, created_at)
SELECT s.id, 1, 'script', 'Bản dựng trước khi có phiên bản', s.user_id, s.blend_url, s.glb_url, s.files_bytes, s.objects, s.config->'blanket', s.updated_at
  FROM flexiprint.ct_studios s
 WHERE s.blend_url IS NOT NULL AND s.version = 0
ON CONFLICT (studio_id, n) DO NOTHING;
UPDATE flexiprint.ct_studios s SET version = 1 WHERE s.version = 0 AND s.blend_url IS NOT NULL;
UPDATE flexiprint.ct_studio_shots sh SET renders = jsonb_build_object('1', sh.template)
  FROM flexiprint.ct_studios s
 WHERE sh.studio_id = s.id AND s.version = 1 AND sh.status = 'ready' AND sh.renders = '{}'::jsonb;

ALTER TABLE flexiprint.ct_studio_versions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ct_studio_versions_all" ON flexiprint.ct_studio_versions;
CREATE POLICY "ct_studio_versions_all" ON flexiprint.ct_studio_versions FOR ALL TO authenticated USING (TRUE) WITH CHECK (TRUE);
GRANT SELECT, INSERT, UPDATE, DELETE ON flexiprint.ct_studio_versions TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
