import type { Pool } from 'pg';
import type { AllocationSnapshot, BusinessRejection, OrderRecord } from '../../contracts.js';
import { mapOrderRow, ORDER_SELECT_COLUMNS, type OrderQueryRow } from '../queries/repository.js';

interface PlacementOrderRow extends OrderQueryRow {
  requestHash: string;
}

const PLACEMENT_SELECT_COLUMNS = `${ORDER_SELECT_COLUMNS}, request_hash AS "requestHash"`;

export interface StoredPlacementOrder {
  order: OrderRecord;
  requestHash: string;
}

export interface InsertPendingOrderInput {
  id: string;
  buyerId: string;
  offerId: string;
  quantity: number;
  idempotencyKey: string;
  requestHash: string;
  now: Date;
}

export interface OrderPlacementRepository {
  insertPendingOrFindExisting(input: InsertPendingOrderInput): Promise<{ created: boolean; record: StoredPlacementOrder }>;
  confirmPendingOrder(orderId: string, snapshot: AllocationSnapshot, now: Date): Promise<OrderRecord | null>;
  failPendingOrder(orderId: string, failure: BusinessRejection, now: Date): Promise<OrderRecord | null>;
  findById(orderId: string): Promise<OrderRecord | null>;
  listPending(limit: number): Promise<OrderRecord[]>;
}

function mapPlacementRow(row: PlacementOrderRow): StoredPlacementOrder {
  return {
    order: mapOrderRow(row),
    requestHash: row.requestHash,
  };
}

export class PostgresOrderPlacement implements OrderPlacementRepository {
  constructor(private readonly pool: Pool) {}

  async insertPendingOrFindExisting(
    input: InsertPendingOrderInput,
  ): Promise<{ created: boolean; record: StoredPlacementOrder }> {
    const inserted = await this.pool.query<PlacementOrderRow>(
      `INSERT INTO orders (id, buyer_id, offer_id, quantity, idempotency_key, request_hash, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7, $7)
       ON CONFLICT (buyer_id, idempotency_key) DO NOTHING
       RETURNING ${PLACEMENT_SELECT_COLUMNS}`,
      [input.id, input.buyerId, input.offerId, input.quantity, input.idempotencyKey, input.requestHash, input.now],
    );

    const insertedRow = inserted.rows[0];
    if (insertedRow) {
      return { created: true, record: mapPlacementRow(insertedRow) };
    }

    const existing = await this.pool.query<PlacementOrderRow>(
      `SELECT ${PLACEMENT_SELECT_COLUMNS}
       FROM orders
       WHERE buyer_id = $1 AND idempotency_key = $2`,
      [input.buyerId, input.idempotencyKey],
    );
    const existingRow = existing.rows[0];
    if (!existingRow) {
      throw new Error('Order conflict occurred but existing record could not be loaded.');
    }
    return { created: false, record: mapPlacementRow(existingRow) };
  }

  async confirmPendingOrder(orderId: string, snapshot: AllocationSnapshot, now: Date): Promise<OrderRecord | null> {
    const result = await this.pool.query<OrderQueryRow>(
      `UPDATE orders
       SET status = 'CONFIRMED', snapshot = $2::jsonb, updated_at = $3
       WHERE id = $1 AND status = 'PENDING'
       RETURNING ${ORDER_SELECT_COLUMNS}`,
      [orderId, JSON.stringify(snapshot), now],
    );
    const row = result.rows[0];
    return row ? mapOrderRow(row) : null;
  }

  async failPendingOrder(orderId: string, failure: BusinessRejection, now: Date): Promise<OrderRecord | null> {
    const result = await this.pool.query<OrderQueryRow>(
      `UPDATE orders
       SET status = 'FAILED', failure = $2::jsonb, updated_at = $3
       WHERE id = $1 AND status = 'PENDING'
       RETURNING ${ORDER_SELECT_COLUMNS}`,
      [orderId, JSON.stringify(failure), now],
    );
    const row = result.rows[0];
    return row ? mapOrderRow(row) : null;
  }

  async findById(orderId: string): Promise<OrderRecord | null> {
    const result = await this.pool.query<OrderQueryRow>(
      `SELECT ${ORDER_SELECT_COLUMNS} FROM orders WHERE id = $1`,
      [orderId],
    );
    const row = result.rows[0];
    return row ? mapOrderRow(row) : null;
  }

  async listPending(limit: number): Promise<OrderRecord[]> {
    const result = await this.pool.query<OrderQueryRow>(
      `WITH batch AS (
         SELECT id FROM orders
         WHERE status = 'PENDING'
         ORDER BY last_reconciled_at ASC NULLS FIRST, created_at ASC, id ASC
         LIMIT $1 FOR UPDATE SKIP LOCKED
       ), claimed AS (
         UPDATE orders SET last_reconciled_at = clock_timestamp()
         WHERE id IN (SELECT id FROM batch) AND status = 'PENDING'
         RETURNING ${ORDER_SELECT_COLUMNS}
       )
       SELECT * FROM claimed ORDER BY "createdAt" ASC, id ASC`,
      [limit],
    );
    return result.rows.map(mapOrderRow);
  }
}
