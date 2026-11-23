import { createServer, type Server, type RequestListener } from 'node:http';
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
function gateway(url: string) { return createGatewayApp({ tokens, identityUrl: url, catalogUrl: url, orderUrl: url, logger: () => {}, timeoutMs: 40, retryDelayMs: 1 }); }
describe('Gateway routing and policy', () => {
  it('forwards the original API prefix, query and request ID to Catalog', async () => {
    let seen = '';
    const url = await upstream((req, res) => { seen = req.url ?? ''; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: [], meta: { requestId: req.headers['x-request-id'] } })); });
    const response = await request(gateway(url)).get('/api/v1/offers?page=2').expect(200);
    expect(seen).toBe('/api/v1/offers?page=2'); expect(response.body.meta.requestId).toBe(response.headers['x-request-id']);
  });
  it('preserves business status, envelope and Location without retrying a write', async () => {
    let calls = 0;
    const url = await upstream((_req, res) => { calls++; res.writeHead(409, { 'Content-Type': 'application/json', Location: '/api/v1/orders/x' }).end(JSON.stringify({ error: { code: 'OUT_OF_STOCK', message: 'No stock.' }, meta: { requestId: 'upstream-id' } })); });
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
    const url = await upstream((req, res) => { seen = req.headers; res.setHeader('Content-Type', 'application/json'); res.end('{}'); });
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
    const response = await request(gateway(url)).get('/api/v1/offers');
    expect(response.status).toBe(504); expect(calls).toBe(2);
  });
});
