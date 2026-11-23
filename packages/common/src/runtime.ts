import type { Express } from 'express';
import { jsonLogger } from './http.js';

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
