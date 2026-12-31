-- The print file of a cart drawn by the server (server/cart-print.ts, 2026-12-31).
-- print_status: NULL = made on the customer's phone (as before) · pending · done · failed (print_error = why).
ALTER TABLE flexiprint.ct_carts ADD COLUMN IF NOT EXISTS print_status TEXT;
ALTER TABLE flexiprint.ct_carts ADD COLUMN IF NOT EXISTS print_error TEXT;
CREATE INDEX IF NOT EXISTS ct_carts_print_pending_idx ON flexiprint.ct_carts (created_at) WHERE print_status = 'pending';

NOTIFY pgrst, 'reload schema';
