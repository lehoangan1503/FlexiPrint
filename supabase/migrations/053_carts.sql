-- =====================================================
-- Customize Tool 053 — every storefront Add to cart is kept (asked 2026-12-21)
--
-- A customer who designs, adds to cart, starts checkout but never types an email leaves nothing in Shopify
-- (no abandoned checkout). The storefront now POSTs public/carts/<productId> after its preview / print uploads:
-- the row keeps the product, the preview + print file urls and the line-item properties.
-- Read by the team (GET carts, MCP list_carts) and by Internal System (GET carts-feed, Bearer CT_CARTS_TOKEN) —
-- the «Giỏ chưa có email» tab of its Abandoned Checkouts page.
--
-- Additive; run after 001–052. Re-runnable.
-- =====================================================

CREATE TABLE IF NOT EXISTS flexiprint.ct_carts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id    UUID NOT NULL,
  store_id      TEXT,
  product_name  TEXT NOT NULL DEFAULT '',
  sku           TEXT,
  preview_urls  JSONB NOT NULL DEFAULT '[]'::jsonb,
  print_urls    JSONB NOT NULL DEFAULT '[]'::jsonb,
  properties    JSONB NOT NULL DEFAULT '[]'::jsonb,
  page_url      TEXT,
  ip            TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ct_carts_created_idx ON flexiprint.ct_carts (created_at DESC);

ALTER TABLE flexiprint.ct_carts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ct_carts_read" ON flexiprint.ct_carts;
CREATE POLICY "ct_carts_read" ON flexiprint.ct_carts FOR SELECT TO authenticated USING (TRUE);
GRANT SELECT ON flexiprint.ct_carts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON flexiprint.ct_carts TO service_role;

NOTIFY pgrst, 'reload schema';
