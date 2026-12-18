import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { LogEvent } from '@frc/common';
import { HttpCatalogClient } from '../src/clients/catalog-client.js';
import type { AllocationInput } from '../src/contracts.js';
import { buildSnapshot } from './helpers.js';

interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

const activeServers: ReturnType<typeof createServer>[] = [];

async function startStubServer(
  handler: (req: RecordedRequest, res: ServerResponse, attempt: number) => void | Promise<void>,
): Promise<{ url: string; requests: RecordedRequest[] }> {
  const requests: RecordedRequest[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const record: RecordedRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body,
      };
      requests.push(record);
      void Promise.resolve(handler(record, res, requests.length));
    });
  });
  activeServers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${address.port}`, requests };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const server = activeServers.pop()!;
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

function makeInput(): AllocationInput {
  return {
    orderId: randomUUID(),
    offerId: randomUUID(),
    buyerId: randomUUID(),
    quantity: 2,
  };
}

describe('HttpCatalogClient', () => {
  it('allocates with X-Service-Token and validates the returned snapshot', async () => {
    const input = makeInput();
    const expectedSnapshot = buildSnapshot(input);
    const token = 'secret-internal-token-never-log';
    const logs: LogEvent[] = [];

    const stub = await startStubServer((req, res) => {
      const reqId = String(req.headers['x-request-id'] ?? randomUUID());
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: expectedSnapshot, meta: { requestId: reqId } }));
    });

    const client = new HttpCatalogClient({ baseUrl: stub.url, internalToken: token, logger: e => logs.push(e) });
    const result = await client.allocate(input, { requestId: randomUUID() });

    expect(result).toEqual({ kind: 'allocated', snapshot: expectedSnapshot });
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0]?.method).toBe('PUT');
    expect(stub.requests[0]?.url).toBe(`/internal/reservations/${input.orderId}`);
    expect(stub.requests[0]?.headers['x-service-token']).toBe(token);
    expect(JSON.parse(stub.requests[0]!.body)).toEqual({
      offerId: input.offerId,
      buyerId: input.buyerId,
      quantity: input.quantity,
    });
    expect(JSON.stringify(logs)).not.toContain(token);
  });

  it.each([
    ['mismatched orderId', (snap: Record<string, unknown>) => ({ ...snap, orderId: randomUUID() })],
    ['mismatched offerId', (snap: Record<string, unknown>) => ({ ...snap, offerId: randomUUID() })],
    ['mismatched buyerId', (snap: Record<string, unknown>) => ({ ...snap, buyerId: randomUUID() })],
    ['mismatched quantity', (snap: Record<string, unknown>) => ({ ...snap, quantity: 99 })],
    ['wrong totalPrice', (snap: Record<string, unknown>) => ({ ...snap, totalPrice: 999999 })],
    ['reversed pickup window', (snap: Record<string, unknown>) => ({ ...snap, pickupStartAt: '2026-11-29T15:00:00.000Z', pickupEndAt: '2026-11-29T14:00:00.000Z' })],
    ['extra field', (snap: Record<string, unknown>) => ({ ...snap, unexpected: true })],
  ])('treats invalid snapshot (%s) as unknown, never allocated', async (_label, mutate) => {
    const input = makeInput();
    const badSnapshot = mutate({ ...buildSnapshot(input) });
    const stub = await startStubServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: badSnapshot, meta: { requestId: String(req.headers['x-request-id']) } }));
    });

    const client = new HttpCatalogClient({ baseUrl: stub.url, internalToken: 'tok', logger: () => {} });
    const result = await client.allocate(input);

    expect(result).toEqual({ kind: 'unknown', reason: 'invalid_snapshot' });
  });

  it.each([
    [404, 'OFFER_NOT_FOUND'],
    [409, 'OFFER_NOT_AVAILABLE'],
    [409, 'OUT_OF_STOCK'],
  ] as const)('maps whitelisted business rejection %i %s without retrying', async (status, code) => {
    const input = makeInput();
    const stub = await startStubServer((req, res) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        error: { code, message: `Rejected: ${code}` },
        meta: { requestId: String(req.headers['x-request-id']) },
      }));
    });

    const client = new HttpCatalogClient({ baseUrl: stub.url, internalToken: 'tok', logger: () => {} });
    const result = await client.allocate(input);

    expect(stub.requests).toHaveLength(1);
    expect(result).toEqual({
      kind: 'rejected',
      error: { httpStatus: status, code, message: `Rejected: ${code}` },
    });
  });

  it.each([
    [401, { error: { code: 'UNAUTHORIZED', message: 'Bad token' }, meta: { requestId: randomUUID() } }, 'internal_auth_error'],
    [403, { error: { code: 'FORBIDDEN', message: 'Denied' }, meta: { requestId: randomUUID() } }, 'internal_auth_error'],
    [409, { error: { code: 'RESERVATION_RELEASED', message: 'Already released' }, meta: { requestId: randomUUID() } }, 'unexpected_rejection_response'],
    [404, { error: { code: 'OUT_OF_STOCK', message: 'Mismatched status/code' }, meta: { requestId: randomUUID() } }, 'unexpected_rejection_response'],
    [500, { error: { code: 'INTERNAL_ERROR', message: 'Boom' }, meta: { requestId: randomUUID() } }, 'upstream_server_error'],
  ])('classifies non-whitelisted HTTP %i as unknown and never logs secret token', async (status, payload, expectedReason) => {
    const input = makeInput();
    const token = 'super-secret-svc-token';
    const logs: LogEvent[] = [];
    const stub = await startStubServer((_req, res) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    });

    const client = new HttpCatalogClient({ baseUrl: stub.url, internalToken: token, logger: e => logs.push(e) });
    const result = await client.allocate(input);

    expect(stub.requests).toHaveLength(1);
    expect(result).toEqual({ kind: 'unknown', reason: expectedReason });
    expect(JSON.stringify(logs)).not.toContain(token);
  });

  it('retries 503 once (2 attempts max) and returns allocated when second attempt succeeds', async () => {
    const input = makeInput();
    const snapshot = buildSnapshot(input);
    const stub = await startStubServer((req, res, attempt) => {
      const reqId = String(req.headers['x-request-id']);
      if (attempt === 1) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'UNAVAILABLE', message: 'Try again' }, meta: { requestId: reqId } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: snapshot, meta: { requestId: reqId } }));
    });

    const client = new HttpCatalogClient({
      baseUrl: stub.url,
      internalToken: 'tok',
      logger: () => {},
      policy: { timeoutMs: 800, maxAttempts: 2, retryDelayMs: 50 },
    });
    const result = await client.allocate(input);

    expect(stub.requests).toHaveLength(2);
    expect(result).toEqual({ kind: 'allocated', snapshot });
  });

  it('times out after configured budget and retries once before returning unknown', async () => {
    const input = makeInput();
    const stub = await startStubServer((_req, res) => {
      const timer = setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      }, 400);
      res.on('close', () => clearTimeout(timer));
    });

    const client = new HttpCatalogClient({
      baseUrl: stub.url,
      internalToken: 'tok',
      logger: () => {},
      policy: { timeoutMs: 100, maxAttempts: 2, retryDelayMs: 25 },
    });
    const result = await client.allocate(input);

    expect(stub.requests).toHaveLength(2);
    expect(result).toEqual({ kind: 'unknown', reason: 'upstream_timeout' });
  });

  it('validates release response strictly and treats 404 or bad schema as unknown', async () => {
    const orderId = randomUUID();
    const stub = await startStubServer((req, res, attempt) => {
      const reqId = String(req.headers['x-request-id']);
      if (attempt === 1) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: { orderId, state: 'RELEASED' }, meta: { requestId: reqId } }));
        return;
      }
      if (attempt === 2) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: { orderId, state: 'ALLOCATED' }, meta: { requestId: reqId } }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'RESERVATION_NOT_FOUND', message: 'Missing' }, meta: { requestId: reqId } }));
    });

    const client = new HttpCatalogClient({ baseUrl: stub.url, internalToken: 'tok', logger: () => {} });
    expect(await client.release(orderId)).toEqual({ kind: 'released' });
    expect(await client.release(orderId)).toEqual({ kind: 'unknown', reason: 'invalid_release_response' });
    expect(await client.release(orderId)).toEqual({ kind: 'unknown', reason: 'reservation_not_found' });
  });
});
