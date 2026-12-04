-- =====================================================
-- Customize Tool 044 — hearts on products (asked 2026-12-04: "thả tim lên product, mỗi user đều có thể thả tim,
-- lọc sản phẩm đã thả tim")
--
-- One row per (product, user): any signed-in user may heart any product they can see; each one sees how many
-- hearts a product has and whether they gave one. The list's "Đã thả tim" filter = the caller's own hearts.
-- Written through server/handlers.ts setProductHeart (web PATCH products/:id/heart, MCP heart_product).
--
-- Additive; run after 001–043. Re-runnable.
-- =====================================================

SET search_path TO flexiprint, public;

CREATE TABLE IF NOT EXISTS flexiprint.ct_product_hearts (
  product_id  UUID NOT NULL REFERENCES flexiprint.ct_products(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE DEFAULT auth.uid(),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (product_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_ct_product_hearts_user ON flexiprint.ct_product_hearts(user_id, created_at DESC);

ALTER TABLE flexiprint.ct_product_hearts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ct_product_hearts_read" ON flexiprint.ct_product_hearts;
CREATE POLICY "ct_product_hearts_read" ON flexiprint.ct_product_hearts FOR SELECT TO authenticated USING (TRUE);
DROP POLICY IF EXISTS "ct_product_hearts_own" ON flexiprint.ct_product_hearts;
CREATE POLICY "ct_product_hearts_own" ON flexiprint.ct_product_hearts FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
GRANT SELECT, INSERT, DELETE ON flexiprint.ct_product_hearts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON flexiprint.ct_product_hearts TO service_role;

NOTIFY pgrst, 'reload schema';
