import type { Express } from 'express';
import { isRecord, jsonLogger, type Logger } from './http.js';

export type StartupPhase = 'configuration' | 'migration' | 'seed' | 'listen';
export function logStartupFailure(service: string, phase: StartupPhase, error: unknown, logger: Logger = jsonLogger): void {
  const rawCode = isRecord(error) ? error.code : undefined;
  const code = typeof rawCode === 'string' && (/^[0-9A-Z]{5}$/.test(rawCode) || ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET'].includes(rawCode)) ? rawCode : 'STARTUP_FAILED';
  const reasons: Record<string, string> = { '28P01': 'Database authentication failed.', '3D000': 'Database does not exist.', ECONNREFUSED: 'Database connection refused.', ENOTFOUND: 'Database hostname could not be resolved.', ETIMEDOUT: 'Database connection timed out.', '42601': 'Database rejected migration SQL.' };
  const message = error instanceof Error ? error.message : '';
  const safe = [
    /^[A-Z][A-Z0-9_]* is required\.$/,
    /^JWT_SECRET must have at least 32 bytes\.$/,
    /^Invalid PORT\.$/,
    /^Applied migration changed: [A-Za-z0-9_.-]+$/,
    /^[A-Z][A-Z0-9_]* must be an HTTP origin without credentials or path\.$/,
  ].some(pattern => pattern.test(message));
  logger({ service, event: 'startup_failed', phase, code, reason: safe ? message : (reasons[code] ?? 'Startup phase failed. Check configuration and database health.') });
}

export interface Clock { now(): Date }
export const systemClock: Clock = { now: () => new Date() };

export function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required.`);
  return value;
}
export function readPort(): number {
  const value = Number(process.env.PORT ?? '3000');
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error('Invalid PORT.');
  return value;
}
export function startHttpServer(app: Express, port: number, closeDependencies: () => Promise<void>) {
  const server = app.listen(port, '0.0.0.0', () => jsonLogger({ event: 'listening', port }));
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    const timeout = setTimeout(() => { jsonLogger({ event: 'shutdown_timeout' }); process.exit(1); }, 10000);
    timeout.unref();
    server.close(() => { void closeDependencies().then(() => { clearTimeout(timeout); }).catch(() => { process.exitCode = 1; }); });
    server.closeIdleConnections();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  return server;
}
