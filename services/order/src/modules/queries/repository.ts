import type { Pool } from 'pg';
import type { AllocationSnapshot, OrderFailure, OrderRecord, OrderStatus } from '../../contracts.js';

export interface OrderQueryRow {
  id: string;
  buyerId: string;
  offerId: string;
  quantity: number;
  status: OrderStatus;
  snapshot: AllocationSnapshot | null;
  failure: OrderFailure | null;
  cancellationAcceptedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export const ORDER_SELECT_COLUMNS = [
  'id',
  'buyer_id AS "buyerId"',
  'offer_id AS "offerId"',
  'quantity',
  'status',
  'snapshot',
  'failure',
  'cancellation_accepted_at AS "cancellationAcceptedAt"',
  'created_at AS "createdAt"',
  'updated_at AS "updatedAt"',
].join(', ');

export function mapOrderRow(row: OrderQueryRow): OrderRecord {
  return {
    id: row.id,
    buyerId: row.buyerId,
    offerId: row.offerId,
    quantity: row.quantity,
    status: row.status,
    snapshot: row.snapshot,
    failure: row.failure,
    cancellationAcceptedAt: row.cancellationAcceptedAt ? row.cancellationAcceptedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface OrderQueriesRepository {
  listByBuyer(buyerId: string, page: number, pageSize: number): Promise<{ items: OrderRecord[]; total: number }>;
  findByIdForBuyer(orderId: string, buyerId: string): Promise<OrderRecord | null>;
}

export class PostgresOrderQueries implements OrderQueriesRepository {
  constructor(private readonly pool: Pool) {}

  async listByBuyer(buyerId: string, page: number, pageSize: number): Promise<{ items: OrderRecord[]; total: number }> {
    const offset = (page - 1) * pageSize;
    const countResult = await this.pool.query<{ total: string }>(
      'SELECT COUNT(*)::text AS total FROM orders WHERE buyer_id = $1',
      [buyerId],
    );
    const total = Number(countResult.rows[0]?.total ?? '0');
    if (!Number.isSafeInteger(total) || total < 0) {
      throw new Error('Order count exceeds safe integer bounds.');
    }

    const rowsResult = await this.pool.query<OrderQueryRow>(
      `SELECT ${ORDER_SELECT_COLUMNS}
       FROM orders
       WHERE buyer_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT $2 OFFSET $3`,
      [buyerId, pageSize, offset],
    );

    return {
      items: rowsResult.rows.map(mapOrderRow),
      total,
    };
  }

  async findByIdForBuyer(orderId: string, buyerId: string): Promise<OrderRecord | null> {
    const result = await this.pool.query<OrderQueryRow>(
      `SELECT ${ORDER_SELECT_COLUMNS}
       FROM orders
       WHERE id = $1 AND buyer_id = $2`,
      [orderId, buyerId],
    );
    const row = result.rows[0];
    return row ? mapOrderRow(row) : null;
  }
}
