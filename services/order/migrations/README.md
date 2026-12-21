# Order migrations

Versioned SQL migrations for the Order service (`@frc/order`).

- `001_orders.sql`: creates `orders` with all lifecycle states (`PENDING`, `CONFIRMED`, `FAILED`, `CANCEL_PENDING`, `CANCELLED`, `PICKED_UP`), unique `(buyer_id, idempotency_key)`, state-field integrity checks, and list/reconciliation indexes. No cross-service foreign keys.
- `002_reconciliation_fairness.sql`: adds `last_reconciled_at` and fairness partial indexes for `PENDING` and `CANCEL_PENDING` batch claiming (`FOR UPDATE SKIP LOCKED`).
