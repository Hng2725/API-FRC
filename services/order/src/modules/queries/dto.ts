import { ApiError } from '@frc/common';

export const INT4_MAX = 2_147_483_647;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validationError(path: string[], message: string): ApiError {
  return new ApiError(400, 'VALIDATION_ERROR', 'Invalid request.', [{ path, code: 'invalid_value', message }]);
}

export function parseUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw validationError([field], `${field} must be a valid UUID.`);
  }
  return value.toLowerCase();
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
  const page = parseQueryPositiveInt(query.page, 'page', 1, INT4_MAX);
  const pageSize = parseQueryPositiveInt(query.pageSize, 'pageSize', 20, 100);
  if (!Number.isSafeInteger((page - 1) * pageSize)) {
    throw validationError(['page'], 'Pagination offset exceeds safe integer bounds.');
  }
  return { page, pageSize };
}
