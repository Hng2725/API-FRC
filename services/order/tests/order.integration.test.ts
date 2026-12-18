import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import request from 'supertest';
import SwaggerParser from '@apidevtools/swagger-parser';
import { Ajv } from 'ajv';
import formats from 'ajv-formats';
import { createTokenService, isRecord, type Clock } from '@frc/common';
import { createOrderApp } from '../src/app.js';
import { migrate } from '../src/migrate.js';
import { PostgresOrderPlacement } from '../src/modules/placement/repository.js';
import { reconcilePendingOrders } from '../src/modules/placement/reconciler.js';
import { PostgresOrderQueries } from '../src/modules/queries/repository.js';
import { seed } from '../src/seed.js';
import type { CatalogClient } from '../src/contracts.js';
import { buildSnapshot, FakeCatalogClient } from './helpers.js';

const connectionString = process.env.ORDER_TEST_DATABASE_URL;
if (!connectionString || !new URL(connectionString).pathname.endsWith('_test')) {
  throw new Error('Integration requires an isolated ORDER_TEST_DATABASE_URL ending in _test. Never use the demo DB.');
}

const pool = new Pool({ connectionString, connectionTimeoutMillis: 2000, query_timeout: 5000, max: 12 });
const tokens = createTokenService('order-integration-test-secret-32-bytes');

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
  });
}

beforeAll(async () => {
  await Promise.all([migrate(pool), migrate(pool)]);
  await seed(pool);
});

beforeEach(() => {
  nowMs = Date.parse('2026-11-29T10:30:00.000Z');
});

afterAll(async () => {
  await pool.end();
});

describe('Order PostgreSQL integration', () => {
  it('enforces owner isolation and pagination ordering (createdAt DESC, id DESC) in PostgreSQL', async () => {
    const buyerA = randomUUID();
    const buyerB = randomUUID();
    const offerId = randomUUID();
    const tokenA = await tokens.sign({ userId: buyerA, roles: ['BUYER'] });
    const tokenB = await tokens.sign({ userId: buyerB, roles: ['BUYER'] });
    const app = buildApp(new FakeCatalogClient());

    const createdIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      nowMs = Date.parse('2026-11-29T10:30:00.000Z') + i * 1000;
      const res = await request(app)
        .post('/api/v1/orders')
        .auth(tokenA, { type: 'bearer' })
        .set('Idempotency-Key', `pg-list-${buyerA}-${i}`)
        .send({ offerId, quantity: 1 })
        .expect(201);
      createdIds.push(res.body.data.id as string);
    }

    const otherRes = await request(app)
      .post('/api/v1/orders')
      .auth(tokenB, { type: 'bearer' })
      .set('Idempotency-Key', `pg-list-${buyerB}-0`)
      .send({ offerId, quantity: 2 })
      .expect(201);
    const foreignOrderId = otherRes.body.data.id as string;

    const page1 = await request(app)
      .get('/api/v1/orders?page=1&pageSize=2')
      .auth(tokenA, { type: 'bearer' })
      .expect(200);
    expect(page1.body.meta).toMatchObject({ page: 1, pageSize: 2, total: 3 });
    expect(page1.body.data.map((o: { id: string }) => o.id)).toEqual([createdIds[2], createdIds[1]]);

    const page2 = await request(app)
      .get('/api/v1/orders?page=2&pageSize=2')
      .auth(tokenA, { type: 'bearer' })
      .expect(200);
    expect(page2.body.meta).toMatchObject({ page: 2, pageSize: 2, total: 3 });
    expect(page2.body.data.map((o: { id: string }) => o.id)).toEqual([createdIds[0]]);

    // Buyer A cannot read Buyer B's order
    const forbiddenDetail = await request(app)
      .get(`/api/v1/orders/${foreignOrderId}`)
      .auth(tokenA, { type: 'bearer' })
      .expect(404);
    expect(forbiddenDetail.body.error.code).toBe('ORDER_NOT_FOUND');
  });

  it('produces a single orderId and a single Catalog allocation on concurrent identical requests', async () => {
    const buyerId = randomUUID();
    const offerId = randomUUID();
    const key = `concurrent-same-${randomUUID()}`;
    const token = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });
    const catalog = new FakeCatalogClient();
    catalog.onAllocate = async input => {
      await new Promise(resolve => setTimeout(resolve, 40));
      return { kind: 'allocated', snapshot: buildSnapshot(input) };
    };
    const app = buildApp(catalog);

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app)
          .post('/api/v1/orders')
          .auth(token, { type: 'bearer' })
          .set('Idempotency-Key', key)
          .send({ offerId, quantity: 2 }),
      ),
    );

    const orderIds = new Set(responses.map(res => res.body.data.id as string));
    expect(orderIds.size).toBe(1);
    expect(responses.filter(res => res.status === 201)).toHaveLength(1);
    expect(responses.every(res => [200, 201, 202].includes(res.status))).toBe(true);
    expect(catalog.allocateCalls).toHaveLength(1);

    const dbCount = await pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM orders WHERE buyer_id = $1 AND idempotency_key = $2',
      [buyerId, key],
    );
    expect(Number(dbCount.rows[0]?.count)).toBe(1);
  });

  it('rejects concurrent same key with different payload as 409 IDEMPOTENCY_KEY_REUSED', async () => {
    const buyerId = randomUUID();
    const offerId = randomUUID();
    const key = `concurrent-diff-${randomUUID()}`;
    const token = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });
    const catalog = new FakeCatalogClient();
    const app = buildApp(catalog);

    const [r1, r2] = await Promise.all([
      request(app).post('/api/v1/orders').auth(token, { type: 'bearer' }).set('Idempotency-Key', key).send({ offerId, quantity: 1 }),
      request(app).post('/api/v1/orders').auth(token, { type: 'bearer' }).set('Idempotency-Key', key).send({ offerId, quantity: 3 }),
    ]);

    expect([r1.status, r2.status].sort()).toEqual([201, 409]);
    const conflict = r1.status === 409 ? r1 : r2;
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(catalog.allocateCalls).toHaveLength(1);
  });

  it('recovers PENDING order after simulated crash/restart between Catalog commit and Order update without overwriting terminal states', async () => {
    const buyerId = randomUUID();
    const offerId = randomUUID();
    const key = `restart-recover-${randomUUID()}`;
    const token = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });

    // First process: Catalog returns unknown (e.g., lost response after commit), Order persists PENDING
    const failingCatalog = new FakeCatalogClient();
    failingCatalog.onAllocate = () => ({ kind: 'unknown', reason: 'upstream_timeout' });
    const appBeforeRestart = buildApp(failingCatalog);

    const pendingRes = await request(appBeforeRestart)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .send({ offerId, quantity: 2 })
      .expect(202);
    const orderId = pendingRes.body.data.id as string;
    expect(pendingRes.headers.location).toBe(`/api/v1/orders/${orderId}`);

    // Simulated restart: fresh repository + fresh reconciler + recovered Catalog
    const recoveredCatalog = new FakeCatalogClient();
    const freshRepo = new PostgresOrderPlacement(pool);
    await reconcilePendingOrders({ repository: freshRepo, catalog: recoveredCatalog, clock, logger: () => {} }, 50);

    const appAfterRestart = buildApp(recoveredCatalog);
    const detail = await request(appAfterRestart)
      .get(`/api/v1/orders/${orderId}`)
      .auth(token, { type: 'bearer' })
      .expect(200);
    expect(detail.body.data.status).toBe('CONFIRMED');
    expect(detail.body.data.snapshot.orderId).toBe(orderId);

    // Transition order to PICKED_UP in DB and verify conditional update never reverts it to CONFIRMED
    await pool.query("UPDATE orders SET status = 'PICKED_UP' WHERE id = $1", [orderId]);
    const overwriteAttempt = await freshRepo.confirmPendingOrder(
      orderId,
      buildSnapshot({ orderId, offerId, buyerId, quantity: 2 }),
      clock.now(),
    );
    expect(overwriteAttempt).toBeNull();
    const afterAttempt = await freshRepo.findById(orderId);
    expect(afterAttempt?.status).toBe('PICKED_UP');
  });

  it('handles HTTP placement request and worker racing on the same PENDING order without overwriting state', async () => {
    const buyerId = randomUUID();
    const offerId = randomUUID();
    const key = `worker-request-race-${randomUUID()}`;
    const token = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });
    const repo = new PostgresOrderPlacement(pool);

    let releaseRequestAllocate!: () => void;
    const requestGate = new Promise<void>(resolve => { releaseRequestAllocate = resolve; });
    let workerDone!: Promise<void>;

    const requestCatalog = new FakeCatalogClient();
    requestCatalog.onAllocate = async input => {
      // While HTTP request is mid-flight, worker reconciles the same PENDING order to CONFIRMED
      const workerCatalog = new FakeCatalogClient();
      workerDone = reconcilePendingOrders({ repository: repo, catalog: workerCatalog, clock, logger: () => {} }, 50);
      await workerDone;
      await requestGate;
      return { kind: 'allocated', snapshot: buildSnapshot(input, { unitPrice: 99999 }) };
    };

    const app = buildApp(requestCatalog);
    const reqPromise = request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', key)
      .send({ offerId, quantity: 1 });

    releaseRequestAllocate();
    const res = await reqPromise;

    // Worker already confirmed with default snapshot (25000); HTTP request reads current CONFIRMED (200) and does NOT overwrite!
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('CONFIRMED');
    expect(res.body.data.snapshot.unitPrice).toBe(25000);

    const stored = await repo.findById(res.body.data.id as string);
    expect(stored?.status).toBe('CONFIRMED');
    expect(stored?.snapshot?.unitPrice).toBe(25000);
  });

  it('validates runtime Order responses against dereferenced OpenAPI 3.0.3 schemas', async () => {
    const spec: unknown = await SwaggerParser.dereference(fileURLToPath(new URL('../openapi.yaml', import.meta.url)));
    if (!isRecord(spec) || !isRecord(spec.components) || !isRecord(spec.components.schemas)) {
      throw new Error('Order OpenAPI schemas missing.');
    }
    const ajv = new Ajv({ strict: false, allErrors: true });
    formats.default(ajv);
    const validateOrder = ajv.compile(spec.components.schemas.Order as object);
    const validateFailure = ajv.compile(spec.components.schemas.ApiFailure as object);

    const buyerId = randomUUID();
    const offerId = randomUUID();
    const token = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });
    const app = buildApp(new FakeCatalogClient());

    const created = await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', `openapi-check-${randomUUID()}`)
      .send({ offerId, quantity: 2 })
      .expect(201);
    expect(validateOrder(created.body.data), JSON.stringify(validateOrder.errors)).toBe(true);
    expect(created.body.meta.requestId).toBe(created.headers['x-request-id']);

    const list = await request(app).get('/api/v1/orders').auth(token, { type: 'bearer' }).expect(200);
    expect(list.body.data.length).toBeGreaterThanOrEqual(1);
    expect(validateOrder(list.body.data[0]), JSON.stringify(validateOrder.errors)).toBe(true);

    const notFound = await request(app)
      .get(`/api/v1/orders/${randomUUID()}`)
      .auth(token, { type: 'bearer' })
      .expect(404);
    expect(validateFailure(notFound.body), JSON.stringify(validateFailure.errors)).toBe(true);
  });
});
