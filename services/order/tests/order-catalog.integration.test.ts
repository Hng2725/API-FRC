import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import request from 'supertest';
import { createTokenService, type Clock } from '@frc/common';
import { createCatalogApp } from '../../catalog/src/app.js';
import { migrate as migrateCatalog } from '../../catalog/src/migrate.js';
import { PostgresOffers } from '../../catalog/src/modules/offers/repository.js';
import { PostgresReservations } from '../../catalog/src/modules/reservations/repository.js';
import { createOrderApp } from '../src/app.js';
import { HttpCatalogClient } from '../src/clients/catalog-client.js';
import { migrate as migrateOrder } from '../src/migrate.js';
import { PostgresOrderPlacement } from '../src/modules/placement/repository.js';
import { reconcilePendingOrders } from '../src/modules/placement/reconciler.js';
import { PostgresOrderQueries } from '../src/modules/queries/repository.js';

const orderDbUrl = process.env.ORDER_TEST_DATABASE_URL;
const catalogDbUrl = process.env.CATALOG_TEST_DATABASE_URL;

if (!orderDbUrl || !new URL(orderDbUrl).pathname.endsWith('_test')) {
  throw new Error('Integration requires an isolated ORDER_TEST_DATABASE_URL ending in _test.');
}
if (!catalogDbUrl || !new URL(catalogDbUrl).pathname.endsWith('_test')) {
  throw new Error('Integration requires an isolated CATALOG_TEST_DATABASE_URL ending in _test.');
}

const orderPool = new Pool({ connectionString: orderDbUrl, connectionTimeoutMillis: 2000, query_timeout: 5000, max: 12 });
const catalogPool = new Pool({ connectionString: catalogDbUrl, connectionTimeoutMillis: 2000, query_timeout: 5000, max: 12 });

const tokens = createTokenService('order-catalog-http-integration-secret-32-bytes');
const internalToken = 'order-catalog-http-integration-internal-token';

let nowMs = Date.parse('2026-11-29T10:30:00.000Z');
const clock: Clock = { now: () => new Date(nowMs) };

const openServers: Server[] = [];

async function startRealCatalogHttpServer(afterReserveDelayMs = 0): Promise<{ url: string; server: Server; catalogApp: ReturnType<typeof createCatalogApp> }> {
  const catalogApp = createCatalogApp({
    offers: new PostgresOffers(catalogPool),
    reservations: new PostgresReservations(catalogPool),
    tokens,
    internalToken,
    afterReserveDelayMs,
    clock,
    healthCheck: async () => { await catalogPool.query('SELECT 1'); },
    logger: () => {},
  });
  const server = createServer(catalogApp);
  openServers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${address.port}`, server, catalogApp };
}

function buildOrderAppAgainstCatalog(catalogUrl: string, policyOverrides?: { timeoutMs?: number; maxAttempts?: number; retryDelayMs?: number }) {
  const catalogClient = new HttpCatalogClient({
    baseUrl: catalogUrl,
    internalToken,
    logger: () => {},
    ...(policyOverrides ? { policy: policyOverrides } : {}),
  });
  const placement = new PostgresOrderPlacement(orderPool);
  const queries = new PostgresOrderQueries(orderPool);
  const app = createOrderApp({
    tokens,
    queries,
    placement,
    catalog: catalogClient,
    clock,
    healthCheck: async () => { await orderPool.query('SELECT 1'); },
    logger: () => {},
  });
  return { app, catalogClient, placement };
}

async function createPublishedOfferViaHttp(
  catalogApp: ReturnType<typeof createCatalogApp>,
  merchantId: string,
  options: { totalQuantity: number; price?: number; originalPrice?: number; saleStartAt?: string; pickupStartAt?: string; pickupEndAt?: string },
): Promise<string> {
  const merchantToken = await tokens.sign({ userId: merchantId, roles: ['BUYER', 'MERCHANT'] });
  const created = await request(catalogApp)
    .post('/api/v1/offers')
    .auth(merchantToken, { type: 'bearer' })
    .send({
      title: `RealCatalogOffer-${randomUUID().slice(0, 8)}`,
      description: 'Live HTTP integration offer',
      originalPrice: options.originalPrice ?? 50000,
      price: options.price ?? 22000,
      totalQuantity: options.totalQuantity,
      saleStartAt: options.saleStartAt ?? '2026-11-29T10:00:00.000Z',
      pickupStartAt: options.pickupStartAt ?? '2026-11-29T12:00:00.000Z',
      pickupEndAt: options.pickupEndAt ?? '2026-11-29T14:00:00.000Z',
    })
    .expect(201);

  const offerId = created.body.data.id as string;
  await request(catalogApp)
    .put(`/api/v1/offers/${offerId}/publication`)
    .auth(merchantToken, { type: 'bearer' })
    .send({})
    .expect(200);
  return offerId;
}

beforeAll(async () => {
  await Promise.all([migrateOrder(orderPool), migrateCatalog(catalogPool)]);
});

beforeEach(() => {
  nowMs = Date.parse('2026-11-29T10:30:00.000Z');
});

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop()!;
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

afterAll(async () => {
  await Promise.all([orderPool.end(), catalogPool.end()]);
});

describe('Order <-> real Catalog HTTP integration (BR05, BR06, idempotency, post-commit delay)', () => {
  it('allows only one buyer to win the last unit and computes unitPrice/totalPrice on the server', async () => {
    const { url, catalogApp } = await startRealCatalogHttpServer();
    const { app: orderApp } = buildOrderAppAgainstCatalog(url);
    const offerId = await createPublishedOfferViaHttp(catalogApp, randomUUID(), {
      totalQuantity: 1,
      originalPrice: 60000,
      price: 27000,
    });

    const buyer1Token = await tokens.sign({ userId: randomUUID(), roles: ['BUYER'] });
    const buyer2Token = await tokens.sign({ userId: randomUUID(), roles: ['BUYER'] });

    const [res1, res2] = await Promise.all([
      request(orderApp).post('/api/v1/orders').auth(buyer1Token, { type: 'bearer' }).set('Idempotency-Key', `last-unit-${randomUUID()}`).send({ offerId, quantity: 1 }),
      request(orderApp).post('/api/v1/orders').auth(buyer2Token, { type: 'bearer' }).set('Idempotency-Key', `last-unit-${randomUUID()}`).send({ offerId, quantity: 1 }),
    ]);

    expect([res1.status, res2.status].sort()).toEqual([201, 409]);
    const winner = res1.status === 201 ? res1 : res2;
    const loser = res1.status === 409 ? res1 : res2;

    expect(winner.body.data.status).toBe('CONFIRMED');
    expect(winner.body.data.snapshot.unitPrice).toBe(27000);
    expect(winner.body.data.snapshot.totalPrice).toBe(27000);
    expect(loser.body.error.code).toBe('OUT_OF_STOCK');

    // Verify stock via Catalog public HTTP API (never reading Catalog DB directly from Order)
    const offerAfter = await request(catalogApp).get(`/api/v1/offers/${offerId}`).expect(200);
    expect(offerAfter.body.data.remainingQuantity).toBe(0);
  });

  it('replays same Idempotency-Key without creating a second order or double-decrementing stock', async () => {
    const { url, catalogApp } = await startRealCatalogHttpServer();
    const { app: orderApp } = buildOrderAppAgainstCatalog(url);
    const offerId = await createPublishedOfferViaHttp(catalogApp, randomUUID(), { totalQuantity: 5, price: 18000 });
    const merchantBuyerToken = await tokens.sign({ userId: randomUUID(), roles: ['BUYER', 'MERCHANT'] });
    const key = `real-replay-${randomUUID()}`;

    const first = await request(orderApp)
      .post('/api/v1/orders')
      .auth(merchantBuyerToken, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .send({ offerId, quantity: 2 })
      .expect(201);

    expect(first.body.data.snapshot.totalPrice).toBe(36000);

    const replay = await request(orderApp)
      .post('/api/v1/orders')
      .auth(merchantBuyerToken, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .send({ offerId, quantity: 2 })
      .expect(200);

    expect(replay.body.data.id).toBe(first.body.data.id);
    const offerAfter = await request(catalogApp).get(`/api/v1/offers/${offerId}`).expect(200);
    expect(offerAfter.body.data.remainingQuantity).toBe(3);
  });

  it('rejects BR05 out-of-window order as FAILED OFFER_NOT_AVAILABLE via real Catalog', async () => {
    const { url, catalogApp } = await startRealCatalogHttpServer();
    const { app: orderApp } = buildOrderAppAgainstCatalog(url);
    const offerId = await createPublishedOfferViaHttp(catalogApp, randomUUID(), {
      totalQuantity: 4,
      saleStartAt: '2026-11-29T11:00:00.000Z',
      pickupStartAt: '2026-11-29T12:00:00.000Z',
      pickupEndAt: '2026-11-29T14:00:00.000Z',
    });

    const buyerToken = await tokens.sign({ userId: randomUUID(), roles: ['BUYER'] });
    const key = `br05-${randomUUID()}`;

    // nowMs = 10:30 < saleStartAt 11:00
    const rejected = await request(orderApp)
      .post('/api/v1/orders')
      .auth(buyerToken, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .send({ offerId, quantity: 1 })
      .expect(409);
    expect(rejected.body.error.code).toBe('OFFER_NOT_AVAILABLE');

    // Replay returns the persisted FAILED rejection
    const replayed = await request(orderApp)
      .post('/api/v1/orders')
      .auth(buyerToken, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .send({ offerId, quantity: 1 })
      .expect(409);
    expect(replayed.body.error.code).toBe('OFFER_NOT_AVAILABLE');
  });

  it('handles Catalog post-commit delay cleanly: 202 PENDING, single stock decrement, then worker recovery to CONFIRMED', async () => {
    // 1) Start Catalog with post-commit delay exceeding Order 800ms attempt budget
    const delayed = await startRealCatalogHttpServer(1200);
    const offerId = await createPublishedOfferViaHttp(delayed.catalogApp, randomUUID(), { totalQuantity: 3, price: 25000 });
    const { app: orderApp } = buildOrderAppAgainstCatalog(delayed.url, { timeoutMs: 300, maxAttempts: 2, retryDelayMs: 50 });

    const buyerId = randomUUID();
    const buyerToken = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });
    const key = `post-commit-delay-${randomUUID()}`;

    const pendingRes = await request(orderApp)
      .post('/api/v1/orders')
      .auth(buyerToken, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .send({ offerId, quantity: 2 })
      .expect(202);

    const orderId = pendingRes.body.data.id as string;
    expect(pendingRes.body.data.status).toBe('PENDING');
    expect(pendingRes.headers.location).toBe(`/api/v1/orders/${orderId}`);

    // Stock was committed once in Catalog despite Order timing out twice
    const stockWhilePending = await request(delayed.catalogApp).get(`/api/v1/offers/${offerId}`).expect(200);
    expect(stockWhilePending.body.data.remainingQuantity).toBe(1);

    // 2) Start Catalog without delay (fault cleared), run placement reconciler even after cutoff
    const recovered = await startRealCatalogHttpServer(0);
    const { app: recoveredOrderApp, catalogClient, placement } = buildOrderAppAgainstCatalog(recovered.url);
    nowMs = Date.parse('2026-11-29T13:00:00.000Z'); // past pickupStartAt: Catalog replays saved snapshot

    await reconcilePendingOrders({ repository: placement, catalog: catalogClient, clock, logger: () => {} }, 50);

    const detail = await request(recoveredOrderApp)
      .get(`/api/v1/orders/${orderId}`)
      .auth(buyerToken, { type: 'bearer' })
      .expect(200);
    expect(detail.body.data.status).toBe('CONFIRMED');
    expect(detail.body.data.snapshot.orderId).toBe(orderId);
    expect(detail.body.data.snapshot.totalPrice).toBe(50000);

    // Stock is still decremented only once
    const stockAfterRecovery = await request(recovered.catalogApp).get(`/api/v1/offers/${offerId}`).expect(200);
    expect(stockAfterRecovery.body.data.remainingQuantity).toBe(1);

    // Public POST replay with same Idempotency-Key returns 200 with identical orderId
    const replay = await request(recoveredOrderApp)
      .post('/api/v1/orders')
      .auth(buyerToken, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .send({ offerId, quantity: 2 })
      .expect(200);
    expect(replay.body.data.id).toBe(orderId);
  });
});
