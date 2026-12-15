-- =====================================================
-- Customize Tool 050 — the "Studio 3D" management page (asked 2026-12-15: "thêm một mục quản lý các file 3D, dựng 3D
-- thẳng từ flexiprint, bảo AI thao tác chính xác với bản 3D nào, sửa cái gì trong đó").
--   code    short handle an agent / a person can say ("S7"), unique, given on insert.
--   name    unique (case-insensitive) — the other handle; existing duplicates get " (2)", " (3)".
--   objects the scene's objects as Blender saw them at the last build: [{name, type, location:[x,y,z], size:[x,y,z]}]
--           (export_glb.py prints them; server/render-jobs.ts keeps them) — so an agent knows what is in the room.
--   edits   the studio's deep edits, applied by studio_room.py --edits-json after the room is built (contract in
--           server/studios.ts EDIT_OPS): [{op:"move"|"rotate"|"scale"|"hide"|"material"|"add", object, ...}].
--   files_bytes  sizes of the last build's .blend / .glb, for the list.
-- Additive; run after 049. Re-runnable.
-- =====================================================

SET search_path TO flexiprint, public;

ALTER TABLE flexiprint.ct_studios ADD COLUMN IF NOT EXISTS code INT;
ALTER TABLE flexiprint.ct_studios ADD COLUMN IF NOT EXISTS objects JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE flexiprint.ct_studios ADD COLUMN IF NOT EXISTS edits JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE flexiprint.ct_studios ADD COLUMN IF NOT EXISTS files_bytes JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE SEQUENCE IF NOT EXISTS flexiprint.ct_studio_code_seq;
-- Old studios first, by age.
WITH n AS (SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, id) AS k FROM flexiprint.ct_studios WHERE code IS NULL)
UPDATE flexiprint.ct_studios s SET code = n.k + COALESCE((SELECT MAX(code) FROM flexiprint.ct_studios), 0) FROM n WHERE s.id = n.id;
SELECT setval('flexiprint.ct_studio_code_seq', GREATEST(1, COALESCE((SELECT MAX(code) FROM flexiprint.ct_studios), 0)), (SELECT COUNT(*) > 0 FROM flexiprint.ct_studios));
ALTER TABLE flexiprint.ct_studios ALTER COLUMN code SET DEFAULT nextval('flexiprint.ct_studio_code_seq');
ALTER TABLE flexiprint.ct_studios ALTER COLUMN code SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ct_studios_code_key ON flexiprint.ct_studios(code);
GRANT USAGE, SELECT ON SEQUENCE flexiprint.ct_studio_code_seq TO authenticated, service_role;

-- Unique names: rename the later duplicates.
WITH d AS (
  SELECT id, name, ROW_NUMBER() OVER (PARTITION BY lower(name) ORDER BY created_at, id) AS k FROM flexiprint.ct_studios
)
UPDATE flexiprint.ct_studios s SET name = d.name || ' (' || d.k || ')' FROM d WHERE s.id = d.id AND d.k > 1;
CREATE UNIQUE INDEX IF NOT EXISTS ct_studios_name_key ON flexiprint.ct_studios(lower(name));

NOTIFY pgrst, 'reload schema';
