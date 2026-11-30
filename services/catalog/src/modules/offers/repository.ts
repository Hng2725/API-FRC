import type { Pool, PoolClient } from 'pg';
import { ApiError } from '@frc/common';
import type { NewOffer, OfferPage, OfferPatch, OfferRecord, OfferRepository, OfferStatus } from './types.js';

interface OfferRow {
  id: string;
  merchantId: string;
  title: string;
  description: string;
  originalPrice: number;
  price: number;
  totalQuantity: number;
  remainingQuantity: number;
  saleStartAt: Date;
  pickupStartAt: Date;
  pickupEndAt: Date;
  status: OfferStatus;
  createdAt: Date;
  updatedAt: Date;
}

const OFFER_FIELDS = [
  'id',
  'merchant_id AS "merchantId"',
  'title',
  'description',
  'original_price AS "originalPrice"',
  'price',
  'total_quantity AS "totalQuantity"',
  'remaining_quantity AS "remainingQuantity"',
  'sale_start_at AS "saleStartAt"',
  'pickup_start_at AS "pickupStartAt"',
  'pickup_end_at AS "pickupEndAt"',
  'status',
  'created_at AS "createdAt"',
  'updated_at AS "updatedAt"',
].join(', ');

export function mapOfferRow(row: OfferRow): OfferRecord {
  return {
    id: row.id,
    merchantId: row.merchantId,
    title: row.title,
    description: row.description,
    originalPrice: row.originalPrice,
    price: row.price,
    totalQuantity: row.totalQuantity,
    remainingQuantity: row.remainingQuantity,
    saleStartAt: row.saleStartAt.toISOString(),
    pickupStartAt: row.pickupStartAt.toISOString(),
    pickupEndAt: row.pickupEndAt.toISOString(),
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function withTx<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export class PostgresOffers implements OfferRepository {
  constructor(private readonly pool: Pool) {}

  async listPublished(page: number, pageSize: number): Promise<OfferPage> {
    const offset = (page - 1) * pageSize;
    const countResult = await this.pool.query<{ total: number }>(
      "SELECT count(*)::int AS total FROM offers WHERE status = 'PUBLISHED'",
    );
    const total = countResult.rows[0]?.total ?? 0;
    const itemsResult = await this.pool.query<OfferRow>(
      `SELECT ${OFFER_FIELDS} FROM offers WHERE status = 'PUBLISHED' ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`,
      [pageSize, offset],
    );
    return { items: itemsResult.rows.map(mapOfferRow), total };
  }

  async findPublishedById(id: string): Promise<OfferRecord | null> {
    const result = await this.pool.query<OfferRow>(
      `SELECT ${OFFER_FIELDS} FROM offers WHERE id = $1 AND status = 'PUBLISHED'`,
      [id],
    );
    return result.rows[0] ? mapOfferRow(result.rows[0]) : null;
  }

  async createDraft(input: NewOffer): Promise<OfferRecord> {
    const result = await this.pool.query<OfferRow>(
      `INSERT INTO offers (id, merchant_id, title, description, original_price, price, total_quantity, remaining_quantity, sale_start_at, pickup_start_at, pickup_end_at, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9, $10, 'DRAFT')
       RETURNING ${OFFER_FIELDS}`,
      [
        input.id,
        input.merchantId,
        input.title,
        input.description,
        input.originalPrice,
        input.price,
        input.totalQuantity,
        input.saleStartAt,
        input.pickupStartAt,
        input.pickupEndAt,
      ],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Offer insert did not return a row.');
    return mapOfferRow(row);
  }

  async updateDraft(id: string, merchantId: string, patch: OfferPatch, validateMerged: (merged: OfferRecord) => void): Promise<OfferRecord> {
    return withTx(this.pool, async client => {
      const existingResult = await client.query<OfferRow>(`SELECT ${OFFER_FIELDS} FROM offers WHERE id = $1 FOR UPDATE`, [id]);
      const existing = existingResult.rows[0];
      if (!existing || existing.merchantId !== merchantId) {
        throw new ApiError(404, 'OFFER_NOT_FOUND', 'Offer not found.');
      }
      if (existing.status !== 'DRAFT') {
        throw new ApiError(409, 'OFFER_IMMUTABLE', 'Published offers cannot be modified.');
      }
      const current = mapOfferRow(existing);
      const nextQuantity = patch.totalQuantity ?? current.totalQuantity;
      const merged: OfferRecord = {
        ...current,
        title: patch.title ?? current.title,
        description: patch.description ?? current.description,
        originalPrice: patch.originalPrice ?? current.originalPrice,
        price: patch.price ?? current.price,
        totalQuantity: nextQuantity,
        remainingQuantity: nextQuantity,
        saleStartAt: patch.saleStartAt ?? current.saleStartAt,
        pickupStartAt: patch.pickupStartAt ?? current.pickupStartAt,
        pickupEndAt: patch.pickupEndAt ?? current.pickupEndAt,
      };
      validateMerged(merged);
      const updated = await client.query<OfferRow>(
        `UPDATE offers
         SET title = $3, description = $4, original_price = $5, price = $6, total_quantity = $7, remaining_quantity = $7,
             sale_start_at = $8, pickup_start_at = $9, pickup_end_at = $10, updated_at = now()
         WHERE id = $1 AND merchant_id = $2 AND status = 'DRAFT'
         RETURNING ${OFFER_FIELDS}`,
        [
          id,
          merchantId,
          merged.title,
          merged.description,
          merged.originalPrice,
          merged.price,
          merged.totalQuantity,
          merged.saleStartAt,
          merged.pickupStartAt,
          merged.pickupEndAt,
        ],
      );
      const row = updated.rows[0];
      if (!row) throw new ApiError(409, 'OFFER_IMMUTABLE', 'Published offers cannot be modified.');
      return mapOfferRow(row);
    });
  }

  async publish(id: string, merchantId: string, validateDraft: (current: OfferRecord) => void): Promise<OfferRecord> {
    return withTx(this.pool, async client => {
      const existingResult = await client.query<OfferRow>(`SELECT ${OFFER_FIELDS} FROM offers WHERE id = $1 FOR UPDATE`, [id]);
      const existing = existingResult.rows[0];
      if (!existing || existing.merchantId !== merchantId) {
        throw new ApiError(404, 'OFFER_NOT_FOUND', 'Offer not found.');
      }
      const current = mapOfferRow(existing);
      if (current.status === 'PUBLISHED') {
        return current;
      }
      validateDraft(current);
      const updated = await client.query<OfferRow>(
        `UPDATE offers SET status = 'PUBLISHED', updated_at = now() WHERE id = $1 AND merchant_id = $2 AND status = 'DRAFT' RETURNING ${OFFER_FIELDS}`,
        [id, merchantId],
      );
      const row = updated.rows[0];
      if (!row) throw new ApiError(409, 'OFFER_NOT_AVAILABLE', 'Offer could not be published.');
      return mapOfferRow(row);
    });
  }
}
