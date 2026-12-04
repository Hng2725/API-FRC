import { createHash } from 'node:crypto';
import { ApiError, isRecord } from '@frc/common';
import { INT4_MAX, parseUuid } from '../queries/dto.js';

const PLACE_ORDER_FIELDS = new Set(['offerId', 'quantity']);
const CONTROL_CHARS_RE = /[\r\n\0]/;

export interface CreateOrderInput {
  offerId: string;
  quantity: number;
}

export function parseIdempotencyKey(raw: string | undefined): string {
  if (typeof raw !== 'string' || raw.trim().length < 1 || raw.length > 128 || CONTROL_CHARS_RE.test(raw)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid request.', [
      {
        path: ['Idempotency-Key'],
        code: 'invalid_value',
        message: 'Idempotency-Key header is required and must be 1 to 128 characters.',
      },
    ]);
  }
  return raw;
}

export function parseCreateOrderBody(body: unknown): CreateOrderInput {
  if (!isRecord(body)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid request.', [
      { path: [], code: 'invalid_type', message: 'Request body must be a JSON object.' },
    ]);
  }

  for (const key of Object.keys(body)) {
    if (!PLACE_ORDER_FIELDS.has(key)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid request.', [
        { path: [key], code: 'unrecognized_key', message: `Unexpected field: ${key}.` },
      ]);
    }
  }

  const offerId = parseUuid(body.offerId, 'offerId');

  const rawQuantity = body.quantity;
  if (typeof rawQuantity !== 'number' || !Number.isInteger(rawQuantity) || rawQuantity < 1 || rawQuantity > INT4_MAX) {
    throw new ApiError(400, 'INVALID_QUANTITY', 'quantity must be a positive integer.', [
      {
        path: ['quantity'],
        code: 'invalid_value',
        message: `quantity must be an integer between 1 and ${INT4_MAX}.`,
      },
    ]);
  }

  return { offerId, quantity: rawQuantity };
}

export function computeOrderRequestHash(input: CreateOrderInput): string {
  const canonical = `${input.offerId.toLowerCase()}:${input.quantity}`;
  return createHash('sha256').update(canonical).digest('hex');
}
