-- =====================================================
-- Customize Tool 049 — a product's own Studio 3D shots (asked 2026-12-15: "có thể gắn sẵn từ product base, cũng có thể
-- gắn ở lớp product vì một số sản phẩm muốn chọn góc riêng"). The product page shows the base's shots (inherited) and
-- the shots pinned here on top of them; any ready shot of any studio can be pinned. Shared like the studios.
-- Additive; run after 048. Re-runnable.
-- =====================================================

SET search_path TO flexiprint, public;

CREATE TABLE IF NOT EXISTS flexiprint.ct_product_shots (
  product_id  UUID NOT NULL REFERENCES flexiprint.ct_products(id) ON DELETE CASCADE,
  shot_id     UUID NOT NULL REFERENCES flexiprint.ct_studio_shots(id) ON DELETE CASCADE,
  sort_order  INT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (product_id, shot_id)
);
CREATE INDEX IF NOT EXISTS idx_ct_product_shots_shot ON flexiprint.ct_product_shots(shot_id);

ALTER TABLE flexiprint.ct_product_shots ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ct_product_shots_all" ON flexiprint.ct_product_shots;
CREATE POLICY "ct_product_shots_all" ON flexiprint.ct_product_shots FOR ALL TO authenticated USING (TRUE) WITH CHECK (TRUE);
GRANT ALL ON flexiprint.ct_product_shots TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
