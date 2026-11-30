import { ApiError, isRecord } from '@frc/common';
import { parsePositiveInt, parseUuid } from '../offers/dto.js';
import type { AllocationInput } from './types.js';

const ALLOCATION_FIELDS = new Set(['offerId', 'buyerId', 'quantity']);

export function parseAllocationBody(orderIdParam: unknown, body: unknown): AllocationInput {
  const orderId = parseUuid(orderIdParam, 'orderId');
  if (!isRecord(body)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid request.', [{ path: [], code: 'invalid_type', message: 'Request body must be a JSON object.' }]);
  }
  for (const key of Object.keys(body)) {
    if (!ALLOCATION_FIELDS.has(key)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid request.', [{ path: [key], code: 'unrecognized_key', message: `Unexpected field: ${key}.` }]);
    }
  }
  return {
    orderId,
    offerId: parseUuid(body.offerId, 'offerId'),
    buyerId: parseUuid(body.buyerId, 'buyerId'),
    quantity: parsePositiveInt(body.quantity, 'quantity'),
  };
}

export function allocationFingerprint(input: Pick<AllocationInput, 'offerId' | 'buyerId' | 'quantity'>): string {
  return `${input.offerId.toLowerCase()}:${input.buyerId.toLowerCase()}:${input.quantity}`;
}
