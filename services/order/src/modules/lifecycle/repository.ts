import type { Pool } from 'pg';
import type { AllocationSnapshot, OrderStatus } from '../../contracts.js';
import type { LifecycleRepository, OrderFailure, OrderRecord } from './types.js';

interface OrderRow {
  id: string;
  buyer_id: string;
  offer_id: string;
  quantity: number;
  status: OrderStatus;
  snapshot: AllocationSnapshot | null;
  failure: OrderFailure | null;
  cancellation_accepted_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

const ORDER_COLUMNS = `
  id,
  buyer_id,
  offer_id,
  quantity,
  status,
  snapshot,
  failure,
  cancellation_accepted_at,
  created_at,
  updated_at
`;

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapOrderRow(row: OrderRow): OrderRecord {
  return {
    id: row.id,
    buyerId: row.buyer_id,
    offerId: row.offer_id,
    quantity: row.quantity,
    status: row.status,
    snapshot: row.snapshot,
    failure: row.failure,
    cancellationAcceptedAt: row.cancellation_accepted_at === null ? null : toIso(row.cancellation_accepted_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export class PgLifecycleRepository implements LifecycleRepository {
  constructor(private readonly db: Pool) {}

  async findByIdForBuyer(orderId: string, buyerId: string): Promise<OrderRecord | null> {
    const result = await this.db.query<OrderRow>(
      `SELECT ${ORDER_COLUMNS}
       FROM orders
       WHERE id = $1 AND buyer_id = $2`,
      [orderId, buyerId],
    );
    const row = result.rows[0];
    return row ? mapOrderRow(row) : null;
  }

  async markCancelPending(orderId: string, buyerId: string, acceptedAtIso: string): Promise<OrderRecord | null> {
    const result = await this.db.query<OrderRow>(
      `UPDATE orders
       SET status = 'CANCEL_PENDING',
           cancellation_accepted_at = $3::timestamptz,
           updated_at = $3::timestamptz
       WHERE id = $1
         AND buyer_id = $2
         AND status = 'CONFIRMED'
         AND snapshot IS NOT NULL
         AND (snapshot->>'pickupStartAt')::timestamptz > $3::timestamptz
       RETURNING ${ORDER_COLUMNS}`,
      [orderId, buyerId, acceptedAtIso],
    );
    const row = result.rows[0];
    return row ? mapOrderRow(row) : null;
  }

  async markCancelled(orderId: string, updatedAtIso: string): Promise<OrderRecord | null> {
    const result = await this.db.query<OrderRow>(
      `UPDATE orders
       SET status = 'CANCELLED',
           updated_at = $2::timestamptz
       WHERE id = $1
         AND status = 'CANCEL_PENDING'
       RETURNING ${ORDER_COLUMNS}`,
      [orderId, updatedAtIso],
    );
    const row = result.rows[0];
    return row ? mapOrderRow(row) : null;
  }

  async markPickedUp(orderId: string, buyerId: string, updatedAtIso: string): Promise<OrderRecord | null> {
    const result = await this.db.query<OrderRow>(
      `UPDATE orders
       SET status = 'PICKED_UP',
           updated_at = $3::timestamptz
       WHERE id = $1
         AND buyer_id = $2
         AND status = 'CONFIRMED'
         AND snapshot IS NOT NULL
         AND (snapshot->>'pickupStartAt')::timestamptz <= $3::timestamptz
         AND (snapshot->>'pickupEndAt')::timestamptz > $3::timestamptz
       RETURNING ${ORDER_COLUMNS}`,
      [orderId, buyerId, updatedAtIso],
    );
    const row = result.rows[0];
    return row ? mapOrderRow(row) : null;
  }

  async listCancelPending(limit: number): Promise<OrderRecord[]> {
    const safeLimit = Math.max(0, Math.trunc(limit));
    if (safeLimit === 0) return [];
    const result = await this.db.query<OrderRow>(
      `WITH batch AS (
         SELECT id FROM orders
         WHERE status = 'CANCEL_PENDING'
         ORDER BY last_reconciled_at ASC NULLS FIRST, created_at ASC, id ASC
         LIMIT $1 FOR UPDATE SKIP LOCKED
       ), claimed AS (
         UPDATE orders SET last_reconciled_at = clock_timestamp()
         WHERE id IN (SELECT id FROM batch) AND status = 'CANCEL_PENDING'
         RETURNING ${ORDER_COLUMNS}
       )
       SELECT * FROM claimed ORDER BY created_at ASC, id ASC`,
      [safeLimit],
    );
    return result.rows.map(mapOrderRow);
  }
}
