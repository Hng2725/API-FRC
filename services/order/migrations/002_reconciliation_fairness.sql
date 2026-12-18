-- Persist batch scheduling independently of business updated_at timestamps.
ALTER TABLE orders ADD COLUMN last_reconciled_at TIMESTAMPTZ NULL;
CREATE INDEX orders_pending_fairness_idx
  ON orders (last_reconciled_at ASC NULLS FIRST, created_at ASC, id ASC)
  WHERE status = 'PENDING';
CREATE INDEX orders_cancel_pending_fairness_idx
  ON orders (last_reconciled_at ASC NULLS FIRST, created_at ASC, id ASC)
  WHERE status = 'CANCEL_PENDING';
