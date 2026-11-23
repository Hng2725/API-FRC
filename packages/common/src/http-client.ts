export interface HttpInput { url: string; method: string; headers?: Record<string, string>; body?: string }
export interface HttpPolicy { timeoutMs: number; maxAttempts: number; retryDelayMs: number; totalTimeoutMs?: number }
export interface HttpResult { status: number; headers: Record<string, string>; body: string; attempts: number }
export class TransportError extends Error {
  constructor(public readonly kind: 'timeout' | 'unavailable', public readonly attempts: number) { super(`Upstream ${kind}.`); }
}
export async function requestHttp(input: HttpInput, policy: HttpPolicy, logger: Logger = jsonLogger): Promise<HttpResult> {
  if (!Number.isInteger(policy.maxAttempts) || policy.maxAttempts < 1 || policy.maxAttempts > 5 || policy.timeoutMs <= 0 || policy.retryDelayMs < 0) throw new Error('Invalid HTTP retry policy.');
  const deadline = Date.now() + (policy.totalTimeoutMs ?? policy.timeoutMs * policy.maxAttempts + policy.retryDelayMs * (policy.maxAttempts - 1));
  for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
    const budget = Math.min(policy.timeoutMs, deadline - Date.now());
    if (budget <= 0) throw new TransportError('timeout', attempt - 1);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), budget);
    const start = performance.now();
    try {
      const response = await fetch(input.url, { method: input.method, headers: input.headers ?? {}, ...(input.body === undefined ? {} : { body: input.body }), signal: controller.signal, redirect: 'manual' });
      const body = await response.text();
      logger({ event: 'upstream_attempt', requestId: input.headers?.['X-Request-Id'], operationId: input.headers?.['X-Operation-Id'], attempt, method: input.method, statusCode: response.status, latencyMs: Math.round(performance.now() - start) });
      if (![502, 503, 504].includes(response.status) || attempt === policy.maxAttempts) return { status: response.status, headers: Object.fromEntries(response.headers), body, attempts: attempt };
    } catch {
      const kind = controller.signal.aborted ? 'timeout' : 'unavailable';
      logger({ event: 'upstream_attempt', requestId: input.headers?.['X-Request-Id'], operationId: input.headers?.['X-Operation-Id'], attempt, method: input.method, failure: kind, latencyMs: Math.round(performance.now() - start) });
      if (attempt === policy.maxAttempts) throw new TransportError(kind, attempt);
    } finally { clearTimeout(timer); }
    await delay(Math.min(policy.retryDelayMs, Math.max(0, deadline - Date.now())));
  }
  throw new TransportError('unavailable', policy.maxAttempts);
}
import { setTimeout as delay } from 'node:timers/promises';
import { jsonLogger, type Logger } from './http.js';

