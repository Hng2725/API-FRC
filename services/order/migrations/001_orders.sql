CREATE TABLE orders (
  id UUID PRIMARY KEY,
  buyer_id UUID NOT NULL,
  offer_id UUID NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  idempotency_key TEXT NOT NULL CHECK (length(btrim(idempotency_key)) > 0 AND length(idempotency_key) <= 128),
  request_hash TEXT NOT NULL CHECK (length(request_hash) > 0),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'CONFIRMED', 'FAILED', 'CANCEL_PENDING', 'CANCELLED', 'PICKED_UP')),
  snapshot JSONB NULL,
  failure JSONB NULL,
  cancellation_accepted_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT orders_buyer_idempotency_key_unique UNIQUE (buyer_id, idempotency_key),
  CONSTRAINT orders_state_fields_check CHECK (
    (status = 'PENDING' AND snapshot IS NULL AND failure IS NULL AND cancellation_accepted_at IS NULL)
    OR (status = 'CONFIRMED' AND snapshot IS NOT NULL AND failure IS NULL AND cancellation_accepted_at IS NULL)
    OR (status = 'FAILED' AND snapshot IS NULL AND failure IS NOT NULL AND cancellation_accepted_at IS NULL)
    OR (status = 'CANCEL_PENDING' AND snapshot IS NOT NULL AND failure IS NULL AND cancellation_accepted_at IS NOT NULL)
    OR (status = 'CANCELLED' AND snapshot IS NOT NULL AND failure IS NULL AND cancellation_accepted_at IS NOT NULL)
    OR (status = 'PICKED_UP' AND snapshot IS NOT NULL AND failure IS NULL AND cancellation_accepted_at IS NULL)
  )
);

CREATE INDEX orders_buyer_list_idx ON orders (buyer_id, created_at DESC, id DESC);
CREATE INDEX orders_pending_reconcile_idx ON orders (created_at ASC, id ASC) WHERE status = 'PENDING';
CREATE INDEX orders_cancel_pending_reconcile_idx ON orders (created_at ASC, id ASC) WHERE status = 'CANCEL_PENDING';
