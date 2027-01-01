-- =====================================================
-- Customize Tool 056 — how long each customer picture took (asked 2027-01-02)
--
-- One row per AI drawing asked from a store: when, which store / product / style, every attempt on every image API
-- (draws), the seconds in all, the result. The dashboard's «Thời gian vẽ ảnh» reads it, and the store's progress bar
-- learns from it how long the route in use really takes (server/photo-log.ts).
--
-- status: running · done · failed. Additive; run after 001–055. Re-runnable.
-- =====================================================

CREATE TABLE IF NOT EXISTS flexiprint.ct_photo_log (
  id            UUID PRIMARY KEY,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  site          TEXT,                       -- the page's host (caridora.com)
  product_id    UUID NOT NULL,
  style_id      TEXT NOT NULL,
  style_name    TEXT,
  photos        INTEGER NOT NULL DEFAULT 0, -- 0 = a typed name only
  cached        BOOLEAN NOT NULL DEFAULT FALSE,
  status        TEXT NOT NULL DEFAULT 'running',
  route         TEXT,                       -- what drew it: apimart · cpa · …
  model         TEXT,
  draws         JSONB NOT NULL DEFAULT '[]',-- [{ route, model, ms, ok, error? }]
  draw_ms       INTEGER,
  total_ms      INTEGER,
  photo_url     TEXT,
  error         TEXT
);
CREATE INDEX IF NOT EXISTS ct_photo_log_created_idx ON flexiprint.ct_photo_log (created_at DESC);

ALTER TABLE flexiprint.ct_photo_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "ct_photo_log_read" ON flexiprint.ct_photo_log;
CREATE POLICY "ct_photo_log_read" ON flexiprint.ct_photo_log FOR SELECT TO authenticated USING (TRUE);
GRANT SELECT ON flexiprint.ct_photo_log TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON flexiprint.ct_photo_log TO service_role;

NOTIFY pgrst, 'reload schema';
