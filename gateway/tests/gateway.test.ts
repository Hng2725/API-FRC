import { createServer, request as httpRequest, type Server, type RequestListener } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createTokenService } from '@frc/common';
import { createGatewayApp } from '../src/app.js';

const servers: Server[] = [];
const tokens = createTokenService('gateway-unit-test-secret-at-least-32-bytes');
async function upstream(handler: RequestListener) {
  const server = createServer(handler); servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No TCP address.');
  return `http://127.0.0.1:${address.port}`;
}
afterEach(async () => { for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } });
const actor = { userId: randomUUID(), roles: ['BUYER'] as ['BUYER'] };
function gateway(url: string, timeoutMs = 300) { return createGatewayApp({ tokens, identityUrl: url, catalogUrl: url, orderUrl: url, logger: () => {}, timeoutMs, retryDelayMs: 1 }); }
describe('Gateway routing and policy', () => {
  it('rejects an absolute-form request target without forwarding to a client-selected origin', async () => {
    let trustedCalls = 0; let untrustedCalls = 0;
    const trusted = await upstream((_req, res) => { trustedCalls++; res.setHeader('Content-Type', 'application/json'); res.end('{}'); });
    const untrusted = await upstream((_req, res) => { untrustedCalls++; res.setHeader('Content-Type', 'application/json'); res.end('{}'); });
    const entry = new URL(await upstream(gateway(trusted)));
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest({ hostname: entry.hostname, port: entry.port, path: `${untrusted}/api/v1/offers`, method: 'GET' }, res => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on('error', reject); req.end();
    });
    expect(status).toBe(400); expect(untrustedCalls).toBe(0); expect(trustedCalls).toBe(0);
  });
  it('rejects encoded dot paths that would canonicalize to a different upstream route', async () => {
    let calls = 0;
    const url = await upstream((_req, res) => { calls++; res.setHeader('Content-Type', 'application/json'); res.end('{}'); });
    const entry = new URL(await upstream(gateway(url)));
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest({ hostname: entry.hostname, port: entry.port, path: '/api/v1/offers/%2e%2e', method: 'GET' }, res => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on('error', reject); req.end();
    });
    expect(status).toBe(400); expect(calls).toBe(0);
  });
  it('forwards the original API prefix, query and request ID to Catalog', async () => {
    let seen = '';
    const url = await upstream((req, res) => { seen = req.url ?? ''; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: [], meta: { requestId: req.headers['x-request-id'] } })); });
    const response = await request(gateway(url)).get('/api/v1/offers?page=2').expect(200);
    expect(seen).toBe('/api/v1/offers?page=2'); expect(response.body.meta.requestId).toBe(response.headers['x-request-id']);
  });
  it('preserves business status, envelope and Location without retrying a write', async () => {
    let calls = 0;
    const url = await upstream((req, res) => { calls++; res.writeHead(409, { 'Content-Type': 'application/json', Location: '/api/v1/orders/x' }).end(JSON.stringify({ error: { code: 'OUT_OF_STOCK', message: 'No stock.' }, meta: { requestId: req.headers['x-request-id'] } })); });
    const response = await request(gateway(url)).post('/api/v1/orders').auth(await tokens.sign(actor), { type: 'bearer' }).set('Idempotency-Key', 'test').send({ offerId: randomUUID(), quantity: 1 });
    expect(response.status).toBe(409); expect(response.body.error.code).toBe('OUT_OF_STOCK'); expect(response.headers.location).toBe('/api/v1/orders/x'); expect(calls).toBe(1);
  });
  it('blocks missing auth and roles before contacting the upstream', async () => {
    const app = gateway('http://127.0.0.1:1');
    await request(app).get('/api/v1/orders').expect(401);
    await request(app).post('/api/v1/offers').auth(await tokens.sign(actor), { type: 'bearer' }).send({}).expect(403);
  });
  it('does not expose internal APIs, unknown routes or unapproved methods', async () => {
    const app = gateway('http://127.0.0.1:1');
    await request(app).put('/internal/reservations/x').expect(404);
    await request(app).put('/api/v1/internal/reservations/x').expect(404);
    await request(app).delete('/api/v1/offers/x').expect(404);
  });
  it('strips actor/service headers and forwards only the Bearer credential', async () => {
    let seen: Record<string, unknown> = {};
    const url = await upstream((req, res) => { seen = req.headers; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: {}, meta: { requestId: req.headers['x-request-id'] } })); });
    const token = await tokens.sign(actor);
    await request(gateway(url)).get('/api/v1/users/me').auth(token, { type: 'bearer' }).set('X-User-Id', 'attacker').set('X-Roles', 'MERCHANT').set('X-Service-Token', 'forged').expect(200);
    expect(seen['x-user-id']).toBeUndefined(); expect(seen['x-roles']).toBeUndefined(); expect(seen['x-service-token']).toBeUndefined(); expect(seen.authorization).toBe(`Bearer ${token}`);
  });
  it('returns 503 when an upstream cannot be reached', async () => {
    const response = await request(gateway('http://127.0.0.1:1')).get('/api/v1/offers');
    expect(response.status).toBe(503); expect(response.body.error.code).toBe('UPSTREAM_UNAVAILABLE');
  });
  it('returns 504 for a slow upstream after bounded retries', async () => {
    let calls = 0;
    const url = await upstream(() => { calls++; });
    const response = await request(gateway(url, 40)).get('/api/v1/offers');
    expect(response.status).toBe(504); expect(calls).toBe(2);
  });
  it.each([
    { name: 'missing envelope', status: 200, payload: {} },
    { name: 'null payload', status: 200, payload: null },
    { name: 'mismatched request ID', status: 200, payload: { data: [], meta: { requestId: randomUUID() } } },
    { name: 'error in a success status', status: 200, payload: { error: { code: 'BROKEN', message: 'Wrong status' } } },
    { name: 'success in an error status', status: 409, payload: { data: [] } },
  ])('rejects an invalid common upstream response: $name', async ({ status, payload }) => {
    const url = await upstream((req, res) => {
      const body = typeof payload === 'object' && payload !== null ? { meta: { requestId: req.headers['x-request-id'] }, ...payload } : payload;
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    });
    const response = await request(gateway(url)).get('/api/v1/offers');
    expect(response.status).toBe(503); expect(response.body.error.code).toBe('UPSTREAM_INVALID_RESPONSE');
  });
});
