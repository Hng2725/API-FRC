import { randomUUID } from 'node:crypto';
import {
  isApiFailure,
  isRecord,
  jsonLogger,
  requestHttp,
  TransportError,
  type HttpPolicy,
  type Logger,
} from '@frc/common';
import type {
  AllocateResult,
  AllocationInput,
  AllocationSnapshot,
  BusinessRejection,
  CatalogCallContext,
  CatalogClient,
  ReleaseResult,
} from '../contracts.js';

const INT4_MAX = 2_147_483_647;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

const SNAPSHOT_KEYS = new Set([
  'orderId',
  'offerId',
  'buyerId',
  'merchantId',
  'quantity',
  'unitPrice',
  'totalPrice',
  'pickupStartAt',
  'pickupEndAt',
]);

const RELEASE_KEYS = new Set(['orderId', 'state']);

export const DEFAULT_CATALOG_HTTP_POLICY: Readonly<HttpPolicy> = {
  timeoutMs: 800,
  maxAttempts: 2,
  retryDelayMs: 200,
};

export interface HttpCatalogClientOptions {
  baseUrl: string;
  internalToken: string;
  logger?: Logger;
  policy?: Partial<HttpPolicy>;
}

function normalizeOrigin(rawUrl: string): string {
  const url = new URL(rawUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('CATALOG_URL must be an HTTP origin without credentials or path.');
  }
  return url.origin;
}

function parseStrictIsoDateTime(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = ISO_DATETIME_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year
    || calendarCheck.getUTCMonth() !== month - 1
    || calendarCheck.getUTCDate() !== day
  ) {
    return null;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function parseUuidString(value: unknown): string | null {
  if (typeof value !== 'string' || !UUID_RE.test(value)) return null;
  return value.toLowerCase();
}

function parseInt4Positive(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > INT4_MAX) return null;
  return value;
}

function parseValidEnvelopeData(payload: unknown): Record<string, unknown> | null {
  if (!isRecord(payload) || 'error' in payload) return null;
  if (!isRecord(payload.meta) || typeof payload.meta.requestId !== 'string' || !UUID_RE.test(payload.meta.requestId)) {
    return null;
  }
  if (!isRecord(payload.data)) return null;
  return payload.data;
}

function validateSnapshot(raw: Record<string, unknown>, expected: AllocationInput): AllocationSnapshot | null {
  const keys = Object.keys(raw);
  if (keys.length !== SNAPSHOT_KEYS.size || keys.some(key => !SNAPSHOT_KEYS.has(key))) {
    return null;
  }

  const orderId = parseUuidString(raw.orderId);
  const offerId = parseUuidString(raw.offerId);
  const buyerId = parseUuidString(raw.buyerId);
  const merchantId = parseUuidString(raw.merchantId);
  const quantity = parseInt4Positive(raw.quantity);
  const unitPrice = parseInt4Positive(raw.unitPrice);
  const totalPrice = typeof raw.totalPrice === 'number' && Number.isSafeInteger(raw.totalPrice) && raw.totalPrice >= 1
    ? raw.totalPrice
    : null;
  const pickupStartAt = parseStrictIsoDateTime(raw.pickupStartAt);
  const pickupEndAt = parseStrictIsoDateTime(raw.pickupEndAt);

  if (
    !orderId || !offerId || !buyerId || !merchantId
    || quantity === null || unitPrice === null || totalPrice === null
    || !pickupStartAt || !pickupEndAt
  ) {
    return null;
  }

  if (
    orderId !== expected.orderId.toLowerCase()
    || offerId !== expected.offerId.toLowerCase()
    || buyerId !== expected.buyerId.toLowerCase()
    || quantity !== expected.quantity
  ) {
    return null;
  }

  if (totalPrice !== unitPrice * quantity) {
    return null;
  }

  if (!(Date.parse(pickupStartAt) < Date.parse(pickupEndAt))) {
    return null;
  }

  return {
    orderId,
    offerId,
    buyerId,
    merchantId,
    quantity,
    unitPrice,
    totalPrice,
    pickupStartAt,
    pickupEndAt,
  };
}

function parseWhitelistedRejection(status: number, payload: unknown): BusinessRejection | null {
  if (!isApiFailure(payload) || 'data' in payload) return null;
  const { code, message } = payload.error;
  if (message.trim().length === 0) return null;
  if (status === 404 && code === 'OFFER_NOT_FOUND') {
    return { httpStatus: 404, code, message };
  }
  if (status === 409 && (code === 'OFFER_NOT_AVAILABLE' || code === 'OUT_OF_STOCK')) {
    return { httpStatus: 409, code, message };
  }
  return null;
}

function parseJsonSafe(raw: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false };
  }
}

export class HttpCatalogClient implements CatalogClient {
  private readonly origin: string;
  private readonly internalToken: string;
  private readonly logger: Logger;
  private readonly policy: HttpPolicy;

  constructor(options: HttpCatalogClientOptions) {
    this.origin = normalizeOrigin(options.baseUrl);
    if (!options.internalToken) {
      throw new Error('INTERNAL_SERVICE_TOKEN is required.');
    }
    this.internalToken = options.internalToken;
    this.logger = options.logger ?? jsonLogger;
    this.policy = {
      timeoutMs: options.policy?.timeoutMs ?? DEFAULT_CATALOG_HTTP_POLICY.timeoutMs,
      maxAttempts: options.policy?.maxAttempts ?? DEFAULT_CATALOG_HTTP_POLICY.maxAttempts,
      retryDelayMs: options.policy?.retryDelayMs ?? DEFAULT_CATALOG_HTTP_POLICY.retryDelayMs,
      ...(options.policy?.totalTimeoutMs !== undefined ? { totalTimeoutMs: options.policy.totalTimeoutMs } : {}),
    };
  }

  async allocate(input: AllocationInput, context?: CatalogCallContext): Promise<AllocateResult> {
    const orderId = input.orderId.toLowerCase();
    const offerId = input.offerId.toLowerCase();
    const buyerId = input.buyerId.toLowerCase();
    const requestId = context?.requestId && UUID_RE.test(context.requestId) ? context.requestId : randomUUID();

    let response;
    try {
      response = await requestHttp(
        {
          url: `${this.origin}/internal/reservations/${orderId}`,
          method: 'PUT',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-Service-Token': this.internalToken,
            'X-Request-Id': requestId,
            'X-Operation-Id': orderId,
          },
          body: JSON.stringify({ offerId, buyerId, quantity: input.quantity }),
        },
        this.policy,
        this.logger,
      );
    } catch (error) {
      const reason = error instanceof TransportError
        ? (error.kind === 'timeout' ? 'upstream_timeout' : 'upstream_unavailable')
        : 'upstream_transport_error';
      const attempts = error instanceof TransportError ? error.attempts : 0;
      this.logger({ service: 'order', event: 'catalog_allocate_unknown', requestId, orderId, attempts, reason });
      return { kind: 'unknown', reason };
    }

    const parsed = parseJsonSafe(response.body);
    if (!parsed.ok) {
      this.logger({ service: 'order', event: 'catalog_allocate_unknown', requestId, orderId, attempts: response.attempts, statusCode: response.status, reason: 'malformed_json' });
      return { kind: 'unknown', reason: 'malformed_json' };
    }

    if (response.status === 200) {
      const data = parseValidEnvelopeData(parsed.value);
      const snapshot = data ? validateSnapshot(data, { orderId, offerId, buyerId, quantity: input.quantity }) : null;
      if (snapshot) {
        return { kind: 'allocated', snapshot };
      }
      this.logger({ service: 'order', event: 'catalog_allocate_unknown', requestId, orderId, attempts: response.attempts, statusCode: response.status, reason: 'invalid_snapshot' });
      return { kind: 'unknown', reason: 'invalid_snapshot' };
    }

    if (response.status === 404 || response.status === 409) {
      const rejection = parseWhitelistedRejection(response.status, parsed.value);
      if (rejection) {
        return { kind: 'rejected', error: rejection };
      }
      this.logger({ service: 'order', event: 'catalog_allocate_unknown', requestId, orderId, attempts: response.attempts, statusCode: response.status, reason: 'unexpected_rejection_response' });
      return { kind: 'unknown', reason: 'unexpected_rejection_response' };
    }

    const reason = response.status === 401 || response.status === 403
      ? 'internal_auth_error'
      : response.status >= 500
        ? 'upstream_server_error'
        : `unexpected_http_${response.status}`;
    this.logger({ service: 'order', event: 'catalog_allocate_unknown', requestId, orderId, attempts: response.attempts, statusCode: response.status, reason });
    return { kind: 'unknown', reason };
  }

  async release(rawOrderId: string, context?: CatalogCallContext): Promise<ReleaseResult> {
    const orderId = rawOrderId.toLowerCase();
    const requestId = context?.requestId && UUID_RE.test(context.requestId) ? context.requestId : randomUUID();

    let response;
    try {
      response = await requestHttp(
        {
          url: `${this.origin}/internal/reservations/${orderId}/release`,
          method: 'PUT',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-Service-Token': this.internalToken,
            'X-Request-Id': requestId,
            'X-Operation-Id': orderId,
          },
          body: '{}',
        },
        this.policy,
        this.logger,
      );
    } catch (error) {
      const reason = error instanceof TransportError
        ? (error.kind === 'timeout' ? 'upstream_timeout' : 'upstream_unavailable')
        : 'upstream_transport_error';
      const attempts = error instanceof TransportError ? error.attempts : 0;
      this.logger({ service: 'order', event: 'catalog_release_unknown', requestId, orderId, attempts, reason });
      return { kind: 'unknown', reason };
    }

    const parsed = parseJsonSafe(response.body);
    if (!parsed.ok) {
      this.logger({ service: 'order', event: 'catalog_release_unknown', requestId, orderId, attempts: response.attempts, statusCode: response.status, reason: 'malformed_json' });
      return { kind: 'unknown', reason: 'malformed_json' };
    }

    if (response.status === 200) {
      const data = parseValidEnvelopeData(parsed.value);
      if (data) {
        const keys = Object.keys(data);
        const returnedOrderId = parseUuidString(data.orderId);
        if (keys.length === RELEASE_KEYS.size && keys.every(key => RELEASE_KEYS.has(key)) && returnedOrderId === orderId && data.state === 'RELEASED') {
          return { kind: 'released' };
        }
      }
      this.logger({ service: 'order', event: 'catalog_release_unknown', requestId, orderId, attempts: response.attempts, statusCode: response.status, reason: 'invalid_release_response' });
      return { kind: 'unknown', reason: 'invalid_release_response' };
    }

    const reason = response.status === 404
      ? 'reservation_not_found'
      : response.status === 401 || response.status === 403
        ? 'internal_auth_error'
        : response.status >= 500
          ? 'upstream_server_error'
          : `unexpected_http_${response.status}`;
    this.logger({ service: 'order', event: 'catalog_release_unknown', requestId, orderId, attempts: response.attempts, statusCode: response.status, reason });
    return { kind: 'unknown', reason };
  }
}
