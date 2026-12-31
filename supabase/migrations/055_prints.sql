-- =====================================================
-- Customize Tool 055 — print files drawn by the server are jobs of their own (asked 2026-12-31)
--
-- 054 hung the drawing on the cart row, which the phone reports once and never checks: a lost report left an order
-- with a dead _ct_print link and nobody told. Now the preview upload carries the customer's choices, the job is
-- written here BEFORE the link is handed out, and the link (/print/<id>.png) follows the job.
--
-- status: pending · done · failed (error = why). Additive; run after 001–054. Re-runnable.
-- =====================================================

CREATE TABLE IF NOT EXISTS flexiprint.ct_prints (
  id                UUID PRIMARY KEY,
  product_id        UUID NOT NULL,
  template_version  INTEGER NOT NULL,
  selection         JSONB NOT NULL,
  size              TEXT,
  file_key          TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'pending',
  error             TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ct_prints_open_idx ON flexiprint.ct_prints (created_at) WHERE status <> 'done';

ALTER TABLE flexiprint.ct_prints ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON flexiprint.ct_prints TO service_role;

NOTIFY pgrst, 'reload schema';
