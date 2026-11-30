import { ApiError, isRecord } from '@frc/common';
import type { OfferPatch } from './types.js';

export const INT4_MAX = 2_147_483_647;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

export interface ValidationDetail {
  path: string[];
  code: string;
  message: string;
}

function validationError(path: string[], message: string): ApiError {
  return new ApiError(400, 'VALIDATION_ERROR', 'Invalid request.', [{ path, code: 'invalid_value', message }]);
}

export function parseUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw validationError([field], `${field} must be a valid UUID.`);
  }
  return value.toLowerCase();
}

export function parsePositiveInt(value: unknown, field: string, max = INT4_MAX): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw validationError([field], `${field} must be an integer between 1 and ${max}.`);
  }
  return value;
}

function parsePriceField(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw validationError([field], `${field} must be an integer.`);
  }
  if (value < 1 || value > INT4_MAX) {
    throw new ApiError(422, 'INVALID_PRICE', `${field} must be a positive integer VND within safe 32-bit bounds.`);
  }
  return value;
}

export function parseIsoDateTime(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw validationError([field], `${field} must be an ISO 8601 date-time string.`);
  }
  const match = ISO_DATETIME_RE.exec(value);
  if (!match) {
    throw validationError([field], `${field} must be an ISO 8601 date-time string with timezone.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw validationError([field], `${field} is not a valid calendar date-time.`);
  }
  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (checkDate.getUTCFullYear() !== year || checkDate.getUTCMonth() !== month - 1 || checkDate.getUTCDate() !== day) {
    throw validationError([field], `${field} is not a valid calendar date.`);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw validationError([field], `${field} is not a valid date-time.`);
  }
  return parsed.toISOString();
}

export function validatePriceRule(originalPrice: number, price: number): void {
  if (!Number.isInteger(originalPrice) || !Number.isInteger(price) || price <= 0 || originalPrice <= 0 || price >= originalPrice || originalPrice > INT4_MAX) {
    throw new ApiError(422, 'INVALID_PRICE', 'Price must be a positive integer VND strictly less than originalPrice.');
  }
}

export function validateOfferWindow(saleStartAt: string, pickupStartAt: string, pickupEndAt: string): void {
  const sale = Date.parse(saleStartAt);
  const start = Date.parse(pickupStartAt);
  const end = Date.parse(pickupEndAt);
  if (!(sale < start && start < end)) {
    throw new ApiError(422, 'INVALID_OFFER_WINDOW', 'Offer timestamps must satisfy saleStartAt < pickupStartAt < pickupEndAt.');
  }
}

export function parseEmptyObjectBody(body: unknown): void {
  if (body === undefined) return;
  if (!isRecord(body) || Object.keys(body).length > 0) {
    throw validationError([], 'Request body must be empty.');
  }
}

const OFFER_FIELDS = new Set(['title', 'description', 'originalPrice', 'price', 'totalQuantity', 'saleStartAt', 'pickupStartAt', 'pickupEndAt']);

function assertOnlyOfferFields(body: Record<string, unknown>): void {
  for (const key of Object.keys(body)) {
    if (!OFFER_FIELDS.has(key)) {
      throw validationError([key], `Unexpected field: ${key}.`);
    }
  }
}

function parseTitle(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length < 1) {
    throw validationError(['title'], 'title must be a non-empty string.');
  }
  return value.trim();
}

function parseDescription(value: unknown): string {
  if (typeof value !== 'string') {
    throw validationError(['description'], 'description must be a string.');
  }
  return value;
}

export interface CreateOfferInput {
  title: string;
  description: string;
  originalPrice: number;
  price: number;
  totalQuantity: number;
  saleStartAt: string;
  pickupStartAt: string;
  pickupEndAt: string;
}

export function parseCreateOfferInput(body: unknown): CreateOfferInput {
  if (!isRecord(body)) {
    throw validationError([], 'Request body must be a JSON object.');
  }
  assertOnlyOfferFields(body);
  const title = parseTitle(body.title);
  const description = body.description === undefined ? '' : parseDescription(body.description);
  const originalPrice = parsePriceField(body.originalPrice, 'originalPrice');
  const price = parsePriceField(body.price, 'price');
  validatePriceRule(originalPrice, price);
  const totalQuantity = parsePositiveInt(body.totalQuantity, 'totalQuantity');
  const saleStartAt = parseIsoDateTime(body.saleStartAt, 'saleStartAt');
  const pickupStartAt = parseIsoDateTime(body.pickupStartAt, 'pickupStartAt');
  const pickupEndAt = parseIsoDateTime(body.pickupEndAt, 'pickupEndAt');
  validateOfferWindow(saleStartAt, pickupStartAt, pickupEndAt);
  return { title, description, originalPrice, price, totalQuantity, saleStartAt, pickupStartAt, pickupEndAt };
}

export function parseOfferPatch(body: unknown): OfferPatch {
  if (!isRecord(body)) {
    throw validationError([], 'Request body must be a JSON object.');
  }
  assertOnlyOfferFields(body);
  if (Object.keys(body).length === 0) {
    throw validationError([], 'At least one updatable field is required.');
  }
  const patch: OfferPatch = {};
  if ('title' in body) patch.title = parseTitle(body.title);
  if ('description' in body) patch.description = parseDescription(body.description);
  if ('originalPrice' in body) patch.originalPrice = parsePriceField(body.originalPrice, 'originalPrice');
  if ('price' in body) patch.price = parsePriceField(body.price, 'price');
  if ('totalQuantity' in body) patch.totalQuantity = parsePositiveInt(body.totalQuantity, 'totalQuantity');
  if ('saleStartAt' in body) patch.saleStartAt = parseIsoDateTime(body.saleStartAt, 'saleStartAt');
  if ('pickupStartAt' in body) patch.pickupStartAt = parseIsoDateTime(body.pickupStartAt, 'pickupStartAt');
  if ('pickupEndAt' in body) patch.pickupEndAt = parseIsoDateTime(body.pickupEndAt, 'pickupEndAt');
  return patch;
}

function parseQueryPositiveInt(raw: unknown, field: string, fallback: number, max: number): number {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw validationError([field], `${field} must be a positive integer.`);
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw validationError([field], `${field} must be between 1 and ${max}.`);
  }
  return value;
}

export function parsePaginationQuery(query: Record<string, unknown>): { page: number; pageSize: number } {
  return {
    page: parseQueryPositiveInt(query.page, 'page', 1, INT4_MAX),
    pageSize: parseQueryPositiveInt(query.pageSize, 'pageSize', 20, 100),
  };
}
