-- =====================================================
-- Customize Tool 045 — Studio 3D (asked 2026-12-14: "mỗi product base có thể gắn với 1 hoặc vài studio 3D, hoặc bản 3D
-- chỉ có giường/sofa/giá treo… người dùng tự chọn góc máy để chụp rồi đưa chatgpt làm lại ánh sáng. Mọi thao tác cần
-- phải để AI làm được qua mcp"). Plan: docs/plan/2026-12-14_studio-3d.md (project root, outside repo/).
--
--   ct_studios        a 3D scene made in Blender (room or a lone bed / sofa / rack): its .blend + a light .glb (web
--                     viewer only) on R2, and its config (place, bedstyle, size, fabric, seeds). Shared: everyone sees,
--                     makes, changes and deletes (chúa thượng 2026-12-14: "ai cũng làm được hết").
--   ct_studio_shots   a saved camera of a studio (position, target, focal length, frame ratio + seed): the Blender
--                     template is rendered ONCE per shot, then every design is laid on it.
--   ct_base_studios   which studios a product base uses (n-n), in order.
--
-- Additive; run after 001–044. Re-runnable.
-- =====================================================

SET search_path TO flexiprint, public;

CREATE TABLE IF NOT EXISTS flexiprint.ct_studios (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid(),
  name        TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160),
  kind        TEXT NOT NULL DEFAULT 'room' CHECK (kind IN ('room', 'prop')),
  blend_url   TEXT,
  glb_url     TEXT,
  config      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS flexiprint.ct_studio_shots (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  studio_id     UUID NOT NULL REFERENCES flexiprint.ct_studios(id) ON DELETE CASCADE,
  user_id       UUID REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid(),
  name          TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160),
  camera        JSONB NOT NULL,
  seed          INT NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'pending', 'rendering', 'ready', 'failed')),
  template      JSONB NOT NULL DEFAULT '{}'::jsonb,
  error         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ct_studio_shots_studio ON flexiprint.ct_studio_shots(studio_id, created_at);

CREATE TABLE IF NOT EXISTS flexiprint.ct_base_studios (
  base_product_id UUID NOT NULL REFERENCES flexiprint.ct_base_products(id) ON DELETE CASCADE,
  studio_id       UUID NOT NULL REFERENCES flexiprint.ct_studios(id) ON DELETE CASCADE,
  sort_order      INT NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (base_product_id, studio_id)
);
CREATE INDEX IF NOT EXISTS idx_ct_base_studios_studio ON flexiprint.ct_base_studios(studio_id);

DROP TRIGGER IF EXISTS ct_studios_touch ON flexiprint.ct_studios;
CREATE TRIGGER ct_studios_touch BEFORE UPDATE ON flexiprint.ct_studios
  FOR EACH ROW EXECUTE FUNCTION flexiprint.ct_touch_updated_at();
DROP TRIGGER IF EXISTS ct_studio_shots_touch ON flexiprint.ct_studio_shots;
CREATE TRIGGER ct_studio_shots_touch BEFORE UPDATE ON flexiprint.ct_studio_shots
  FOR EACH ROW EXECUTE FUNCTION flexiprint.ct_touch_updated_at();

ALTER TABLE flexiprint.ct_studios ENABLE ROW LEVEL SECURITY;
ALTER TABLE flexiprint.ct_studio_shots ENABLE ROW LEVEL SECURITY;
ALTER TABLE flexiprint.ct_base_studios ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ct_studios_all" ON flexiprint.ct_studios;
CREATE POLICY "ct_studios_all" ON flexiprint.ct_studios FOR ALL TO authenticated USING (TRUE) WITH CHECK (TRUE);
DROP POLICY IF EXISTS "ct_studio_shots_all" ON flexiprint.ct_studio_shots;
CREATE POLICY "ct_studio_shots_all" ON flexiprint.ct_studio_shots FOR ALL TO authenticated USING (TRUE) WITH CHECK (TRUE);
DROP POLICY IF EXISTS "ct_base_studios_all" ON flexiprint.ct_base_studios;
CREATE POLICY "ct_base_studios_all" ON flexiprint.ct_base_studios FOR ALL TO authenticated USING (TRUE) WITH CHECK (TRUE);

GRANT SELECT, INSERT, UPDATE, DELETE ON flexiprint.ct_studios, flexiprint.ct_studio_shots, flexiprint.ct_base_studios TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON flexiprint.ct_studios, flexiprint.ct_studio_shots, flexiprint.ct_base_studios TO service_role;

NOTIFY pgrst, 'reload schema';
