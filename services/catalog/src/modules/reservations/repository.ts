import type { Pool, PoolClient } from 'pg';
import { ApiError, isRecord } from '@frc/common';
import type { OfferStatus } from '../offers/types.js';
import type {
  AllocateOutcome,
  AllocationInput,
  AllocationSnapshot,
  BusinessRejection,
  ReleaseResult,
  ReservationRepository,
  ReservationState,
} from './types.js';

interface ReservationRow {
  orderId: string;
  offerId: string | null;
  requestedOfferId: string;
  buyerId: string;
  quantity: number;
  requestFingerprint: string;
  state: ReservationState;
  snapshot: AllocationSnapshot | null;
  rejectionHttpStatus: 404 | 409 | null;
  rejectionCode: BusinessRejection['code'] | null;
  rejectionMessage: string | null;
}

interface OfferLockRow {
  id: string;
  merchantId: string;
  price: number;
  remainingQuantity: number;
  saleStartAt: Date;
  pickupStartAt: Date;
  pickupEndAt: Date;
  status: OfferStatus;
}

const RESERVATION_FIELDS = [
  'order_id AS "orderId"',
  'offer_id AS "offerId"',
  'requested_offer_id AS "requestedOfferId"',
  'buyer_id AS "buyerId"',
  'quantity',
  'request_fingerprint AS "requestFingerprint"',
  'state',
  'snapshot',
  'rejection_http_status AS "rejectionHttpStatus"',
  'rejection_code AS "rejectionCode"',
  'rejection_message AS "rejectionMessage"',
].join(', ');

const OFFER_LOCK_FIELDS = [
  'id',
  'merchant_id AS "merchantId"',
  'price',
  'remaining_quantity AS "remainingQuantity"',
  'sale_start_at AS "saleStartAt"',
  'pickup_start_at AS "pickupStartAt"',
  'pickup_end_at AS "pickupEndAt"',
  'status',
].join(', ');

function resolveExisting(row: ReservationRow, fingerprint: string): AllocateOutcome {
  if (row.requestFingerprint !== fingerprint) {
    throw new ApiError(409, 'RESERVATION_PAYLOAD_MISMATCH', 'Order ID was already used with a different reservation payload.');
  }
  if (row.state === 'ALLOCATED') {
    if (!row.snapshot) throw new Error('Allocated reservation is missing snapshot.');
    return { kind: 'allocated', snapshot: row.snapshot };
  }
  if (row.state === 'RELEASED') {
    throw new ApiError(409, 'RESERVATION_RELEASED', 'Reservation has already been released.');
  }
  if (!row.rejectionHttpStatus || !row.rejectionCode || !row.rejectionMessage) {
    throw new Error('Rejected reservation is missing rejection details.');
  }
  return {
    kind: 'rejected',
    error: {
      httpStatus: row.rejectionHttpStatus,
      code: row.rejectionCode,
      message: row.rejectionMessage,
    },
  };
}

export interface PostgresReservationsOptions {
  beforeInsert?: () => void | Promise<void>;
}

export class PostgresReservations implements ReservationRepository {
  constructor(
    private readonly pool: Pool,
    private readonly options: PostgresReservationsOptions = {},
  ) {}

  async allocate(input: AllocationInput, fingerprint: string, now: Date): Promise<AllocateOutcome> {
    const client = await this.pool.connect();
    let inTransaction = false;
    try {
      await client.query('BEGIN');
      inTransaction = true;

      const existing = await this.findLocked(client, input.orderId);
      if (existing) {
        await client.query('COMMIT');
        inTransaction = false;
        return resolveExisting(existing, fingerprint);
      }

      const offerResult = await client.query<OfferLockRow>(
        `SELECT ${OFFER_LOCK_FIELDS} FROM offers WHERE id = $1 FOR UPDATE`,
        [input.offerId],
      );
      const offer = offerResult.rows[0];
      const rejection = this.evaluateRejection(offer, input, now);

      if (this.options.beforeInsert) {
        await this.options.beforeInsert();
      }

      if (rejection) {
        await client.query(
          `INSERT INTO reservations (order_id, offer_id, requested_offer_id, buyer_id, quantity, request_fingerprint, state, rejection_http_status, rejection_code, rejection_message)
           VALUES ($1, $2, $3, $4, $5, $6, 'REJECTED', $7, $8, $9)`,
          [
            input.orderId,
            offer ? offer.id : null,
            input.offerId,
            input.buyerId,
            input.quantity,
            fingerprint,
            rejection.httpStatus,
            rejection.code,
            rejection.message,
          ],
        );
        await client.query('COMMIT');
        inTransaction = false;
        return { kind: 'rejected', error: rejection };
      }

      if (!offer) throw new Error('Expected offer to exist when no rejection was produced.');

      const totalPrice = offer.price * input.quantity;
      if (!Number.isSafeInteger(totalPrice) || totalPrice < 1) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Calculated total price exceeds safe integer bounds.');
      }

      const decremented = await client.query<{ id: string }>(
        `UPDATE offers
         SET remaining_quantity = remaining_quantity - $2, updated_at = now()
         WHERE id = $1 AND status = 'PUBLISHED' AND remaining_quantity >= $2
         RETURNING id`,
        [offer.id, input.quantity],
      );

      if (decremented.rowCount !== 1) {
        const outOfStock: BusinessRejection = {
          httpStatus: 409,
          code: 'OUT_OF_STOCK',
          message: 'Insufficient remaining quantity.',
        };
        await client.query(
          `INSERT INTO reservations (order_id, offer_id, requested_offer_id, buyer_id, quantity, request_fingerprint, state, rejection_http_status, rejection_code, rejection_message)
           VALUES ($1, $2, $3, $4, $5, $6, 'REJECTED', $7, $8, $9)`,
          [
            input.orderId,
            offer.id,
            input.offerId,
            input.buyerId,
            input.quantity,
            fingerprint,
            outOfStock.httpStatus,
            outOfStock.code,
            outOfStock.message,
          ],
        );
        await client.query('COMMIT');
        inTransaction = false;
        return { kind: 'rejected', error: outOfStock };
      }

      const snapshot: AllocationSnapshot = {
        orderId: input.orderId,
        offerId: offer.id,
        buyerId: input.buyerId,
        merchantId: offer.merchantId,
        quantity: input.quantity,
        unitPrice: offer.price,
        totalPrice,
        pickupStartAt: offer.pickupStartAt.toISOString(),
        pickupEndAt: offer.pickupEndAt.toISOString(),
      };

      await client.query(
        `INSERT INTO reservations (order_id, offer_id, requested_offer_id, buyer_id, quantity, request_fingerprint, state, snapshot)
         VALUES ($1, $2, $3, $4, $5, $6, 'ALLOCATED', $7::jsonb)`,
        [input.orderId, offer.id, input.offerId, input.buyerId, input.quantity, fingerprint, JSON.stringify(snapshot)],
      );

      await client.query('COMMIT');
      inTransaction = false;
      return { kind: 'allocated', snapshot };
    } catch (error) {
      if (inTransaction) {
        await client.query('ROLLBACK');
        inTransaction = false;
      }
      if (isRecord(error) && error.code === '23505') {
        const committed = await client.query<ReservationRow>(
          `SELECT ${RESERVATION_FIELDS} FROM reservations WHERE order_id = $1`,
          [input.orderId],
        );
        const row = committed.rows[0];
        if (row) return resolveExisting(row, fingerprint);
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async release(orderId: string): Promise<ReleaseResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const row = await this.findLocked(client, orderId);
      if (!row) {
        throw new ApiError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found.');
      }
      if (row.state === 'RELEASED') {
        await client.query('COMMIT');
        return { orderId: row.orderId, state: 'RELEASED' };
      }
      if (row.state === 'REJECTED') {
        throw new ApiError(409, 'RESERVATION_NOT_ALLOCATED', 'Rejected reservation cannot be released.');
      }

      const updated = await client.query<{ offerId: string; quantity: number }>(
        `UPDATE reservations
         SET state = 'RELEASED', updated_at = now()
         WHERE order_id = $1 AND state = 'ALLOCATED'
         RETURNING offer_id AS "offerId", quantity`,
        [orderId],
      );
      const released = updated.rows[0];
      if (!released) {
        throw new ApiError(409, 'RESERVATION_NOT_ALLOCATED', 'Reservation state changed concurrently.');
      }

      await client.query(
        `UPDATE offers SET remaining_quantity = remaining_quantity + $2, updated_at = now() WHERE id = $1`,
        [released.offerId, released.quantity],
      );
      await client.query('COMMIT');
      return { orderId: row.orderId, state: 'RELEASED' };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async findLocked(client: PoolClient, orderId: string): Promise<ReservationRow | null> {
    const result = await client.query<ReservationRow>(
      `SELECT ${RESERVATION_FIELDS} FROM reservations WHERE order_id = $1 FOR UPDATE`,
      [orderId],
    );
    return result.rows[0] ?? null;
  }

  private evaluateRejection(offer: OfferLockRow | undefined, input: AllocationInput, now: Date): BusinessRejection | null {
    if (!offer) {
      return { httpStatus: 404, code: 'OFFER_NOT_FOUND', message: 'Offer not found.' };
    }
    const nowMs = now.getTime();
    if (offer.status !== 'PUBLISHED' || nowMs < offer.saleStartAt.getTime() || nowMs >= offer.pickupStartAt.getTime()) {
      return { httpStatus: 409, code: 'OFFER_NOT_AVAILABLE', message: 'Offer is not available for reservation.' };
    }
    if (offer.remainingQuantity < input.quantity) {
      return { httpStatus: 409, code: 'OUT_OF_STOCK', message: 'Insufficient remaining quantity.' };
    }
    return null;
  }
}
