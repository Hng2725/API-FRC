import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import express, { type ErrorRequestHandler, type Express, type Response } from 'express';
import { ZodError } from 'zod';

export interface ApiSuccess<T> { data: T; meta: { requestId: string } }
export interface ApiFailure { error: { code: string; message: string; details?: unknown }; meta: { requestId: string } }
export type LogEvent = Readonly<Record<string, string | number | boolean | undefined>>;
export type Logger = (event: LogEvent) => void;
export const jsonLogger: Logger = event => console.log(JSON.stringify({ timestamp: new Date().toISOString(), ...event }));

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly details?: unknown) { super(message); }
}
export function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
export function isApiFailure(value: unknown): value is ApiFailure {
  return isRecord(value) && isRecord(value.error) && typeof value.error.code === 'string' && typeof value.error.message === 'string'
    && isRecord(value.meta) && typeof value.meta.requestId === 'string';
}
export function sendSuccess<T>(res: Response, data: T, status = 200): void {
  res.status(status).json({ data, meta: { requestId: res.locals.requestId } });
}
function sendFailure(res: Response, error: ApiError): void {
  res.status(error.status).json({ error: { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) }, meta: { requestId: res.locals.requestId } });
}
export interface ServiceOptions { serviceName: string; logger?: Logger; healthCheck?: () => Promise<void> }
export function createServiceApp({ serviceName, logger = jsonLogger, healthCheck = async () => {} }: ServiceOptions): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const supplied = req.get('X-Request-Id');
    const requestId = supplied && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(supplied) ? supplied : randomUUID();
    res.locals.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    const start = performance.now();
    res.on('finish', () => logger({ service: serviceName, event: 'http_request', requestId, method: req.method, path: req.path, statusCode: res.statusCode, latencyMs: Math.round(performance.now() - start) }));
    next();
  });
  app.use(express.json({ limit: '32kb' }));
  app.get('/health', async (_req, res) => {
    try { await healthCheck(); sendSuccess(res, { status: 'ok', service: serviceName }); }
    catch { sendFailure(res, new ApiError(503, 'DATABASE_UNAVAILABLE', 'Database is not ready.')); }
  });
  return app;
}
export function finishApp(app: Express, logger: Logger = jsonLogger): Express {
  app.use((_req, _res, next) => next(new ApiError(404, 'NOT_FOUND', 'Resource not found.')));
  const handler: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (res.headersSent) { next(error); return; }
    if (error instanceof ApiError) { sendFailure(res, error); return; }
    if (error instanceof ZodError) { sendFailure(res, new ApiError(400, 'VALIDATION_ERROR', 'Invalid request.', error.issues.map(issue => ({ path: issue.path, code: issue.code, message: issue.message })))); return; }
    if (isRecord(error) && error.type === 'entity.parse.failed') { sendFailure(res, new ApiError(400, 'INVALID_JSON', 'Request body is not valid JSON.')); return; }
    if (isRecord(error) && error.type === 'entity.too.large') { sendFailure(res, new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.')); return; }
    logger({ event: 'unexpected_error', requestId: String(res.locals.requestId), errorType: error instanceof Error ? error.name : 'unknown' });
    sendFailure(res, new ApiError(500, 'INTERNAL_ERROR', 'An unexpected error occurred.'));
  };
  app.use(handler);
  return app;
}
