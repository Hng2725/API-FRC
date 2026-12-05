import { ApiError, isRecord } from '@frc/common';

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

export function parseEmptyObjectBody(body: unknown): void {
  if (body === undefined) return;
  if (!isRecord(body) || Object.keys(body).length > 0) {
    throw validationError([], 'Request body must be empty.');
  }
}
