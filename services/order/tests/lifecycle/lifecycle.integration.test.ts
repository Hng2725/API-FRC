import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import request from 'supertest';
import { createTokenService, type Clock } from '@frc/common';
import type { CatalogClient } from '../../src/contracts.js';
import { createOrderApp } from '../../src/app.js';
import { migrate } from '../../src/migrate.js';
import { createLifecycleRouter, reconcileCancellations } from '../../src/modules/lifecycle/index.js';
import { PostgresOrderPlacement } from '../../src/modules/placement/repository.js';
import { PostgresOrderQueries } from '../../src/modules/queries/repository.js';
import { seed } from '../../src/seed.js';
import { FakeCatalogClient } from '../helpers.js';

const connectionString = process.env.ORDER_TEST_DATABASE_URL;
if (!connectionString || !new URL(connectionString).pathname.endsWith('_test')) {
  throw new Error('Integration requires an isolated ORDER_TEST_DATABASE_URL ending in _test. Never use the demo DB.');
}

const pool = new Pool({ connectionString, connectionTimeoutMillis: 2000, query_timeout: 5000, max: 12 });
const tokens = createTokenService('order-lifecycle-integration-secret-32b');

let nowMs = Date.parse('2026-11-29T10:30:00.000Z');
const clock: Clock = { now: () => new Date(nowMs) };

function buildApp(catalog: CatalogClient) {
  return createOrderApp({
    tokens,
    queries: new PostgresOrderQueries(pool),
    placement: new PostgresOrderPlacement(pool),
    catalog,
    clock,
    healthCheck: async () => { await pool.query('SELECT 1'); },
    logger: () => {},
    lifecycle: {
      deps: { db: pool, catalog, clock },
      createRouter: createLifecycleRouter,
    },
  });
}

beforeAll(async () => {
  await migrate(pool);
  await seed(pool);
});

beforeEach(() => {
  nowMs = Date.parse('2026-11-29T10:30:00.000Z');
});

afterAll(async () => {
  await pool.end();
});

describe('Order lifecycle PostgreSQL integration (BR02, BR07, BR08)', () => {
  it('places an order, cancels before pickupStartAt, and rejects wrong owner with 404', async () => {
    const buyerA = randomUUID();
    const buyerB = randomUUID();
    const offerId = randomUUID();
    const tokenA = await tokens.sign({ userId: buyerA, roles: ['BUYER'] });
    const tokenB = await tokens.sign({ userId: buyerB, roles: ['BUYER'] });
    const catalog = new FakeCatalogClient();
    const app = buildApp(catalog);

    const placed = await request(app)
      .post('/api/v1/orders')
      .auth(tokenA, { type: 'bearer' })
      .set('Idempotency-Key', `pg-cancel-${randomUUID()}`)
      .send({ offerId, quantity: 1 })
      .expect(201);

    const orderId = placed.body.data.id as string;

    await request(app)
      .put(`/api/v1/orders/${orderId}/cancellation`)
      .auth(tokenB, { type: 'bearer' })
      .expect(404);

    const cancelled = await request(app)
      .put(`/api/v1/orders/${orderId}/cancellation`)
      .auth(tokenA, { type: 'bearer' })
      .expect(200);

    expect(cancelled.body.data.status).toBe('CANCELLED');
    expect(cancelled.body.data.cancellationAcceptedAt).toBe('2026-11-29T10:30:00.000Z');
    expect(catalog.releaseCalls).toEqual([orderId]);

    // Replay returns 200 without calling release again
    const replay = await request(app)
      .put(`/api/v1/orders/${orderId}/cancellation`)
      .auth(tokenA, { type: 'bearer' })
      .expect(200);
    expect(replay.body.data.status).toBe('CANCELLED');
    expect(catalog.releaseCalls).toEqual([orderId]);
  });

  it('persists CANCEL_PENDING on unknown release and reconciles to CANCELLED after cutoff', async () => {
    const buyerId = randomUUID();
    const offerId = randomUUID();
    const token = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });
    const catalog = new FakeCatalogClient();
    const app = buildApp(catalog);

    const placed = await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', `pg-reconcile-${randomUUID()}`)
      .send({ offerId, quantity: 1 })
      .expect(201);

    const orderId = placed.body.data.id as string;

    catalog.onRelease = async () => ({ kind: 'unknown', reason: 'timeout' });
    const pending = await request(app)
      .put(`/api/v1/orders/${orderId}/cancellation`)
      .auth(token, { type: 'bearer' })
      .expect(202);
    expect(pending.body.data.status).toBe('CANCEL_PENDING');
    expect(pending.headers['location']).toBe(`/api/v1/orders/${orderId}`);

    // Advance clock past pickupStartAt (2026-11-29T12:00:00.000Z)
    nowMs = Date.parse('2026-11-29T12:30:00.000Z');
    catalog.onRelease = async () => ({ kind: 'released' });

    await reconcileCancellations({ db: pool, catalog, clock }, 50);

    const fetched = await request(app)
      .get(`/api/v1/orders/${orderId}`)
      .auth(token, { type: 'bearer' })
      .expect(200);
    expect(fetched.body.data.status).toBe('CANCELLED');
  });

  it('picks up CONFIRMED order inside window and rejects concurrent/subsequent cancel or replay pickup', async () => {
    const buyerId = randomUUID();
    const offerId = randomUUID();
    const token = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });
    const catalog = new FakeCatalogClient();
    const app = buildApp(catalog);

    const placed = await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', `pg-pickup-${randomUUID()}`)
      .send({ offerId, quantity: 1 })
      .expect(201);
    const orderId = placed.body.data.id as string;

    // Before pickupStartAt -> 409 OUTSIDE_PICKUP_WINDOW
    const early = await request(app)
      .put(`/api/v1/orders/${orderId}/pickup`)
      .auth(token, { type: 'bearer' })
      .expect(409);
    expect(early.body.error.code).toBe('OUTSIDE_PICKUP_WINDOW');

    // Inside [12:00, 14:00) -> 200 PICKED_UP
    nowMs = Date.parse('2026-11-29T12:15:00.000Z');
    const picked = await request(app)
      .put(`/api/v1/orders/${orderId}/pickup`)
      .auth(token, { type: 'bearer' })
      .expect(200);
    expect(picked.body.data.status).toBe('PICKED_UP');
    expect(catalog.releaseCalls).toHaveLength(0);

    // Replay pickup -> 409 CANNOT_PICKUP
    const replay = await request(app)
      .put(`/api/v1/orders/${orderId}/pickup`)
      .auth(token, { type: 'bearer' })
      .expect(409);
    expect(replay.body.error.code).toBe('CANNOT_PICKUP');

    // Cancel after pickup -> 409 CANNOT_CANCEL, no release
    const cancelAfter = await request(app)
      .put(`/api/v1/orders/${orderId}/cancellation`)
      .auth(token, { type: 'bearer' })
      .expect(409);
    expect(cancelAfter.body.error.code).toBe('CANNOT_CANCEL');
    expect(catalog.releaseCalls).toHaveLength(0);
  });

  it('prevents concurrent cancel and pickup from both winning in PostgreSQL', async () => {
    const buyerId = randomUUID();
    const offerId = randomUUID();
    const token = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });
    const catalog = new FakeCatalogClient();
    const app = buildApp(catalog);

    const placed = await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', `pg-race-${randomUUID()}`)
      .send({ offerId, quantity: 1 })
      .expect(201);
    const orderId = placed.body.data.id as string;

    const [cancelRes, pickupRes] = await Promise.all([
      request(app).put(`/api/v1/orders/${orderId}/cancellation`).auth(token, { type: 'bearer' }),
      request(app).put(`/api/v1/orders/${orderId}/pickup`).auth(token, { type: 'bearer' }),
    ]);

    expect(cancelRes.status).toBe(200);
    expect(pickupRes.status).toBe(409);
    expect(catalog.releaseCalls).toEqual([orderId]);
  });
});
