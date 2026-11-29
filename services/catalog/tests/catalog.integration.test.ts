import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import request from 'supertest';
import SwaggerParser from '@apidevtools/swagger-parser';
import { Ajv } from 'ajv';
import formats from 'ajv-formats';
import { createTokenService, isRecord, type Clock } from '@frc/common';
import { createCatalogApp } from '../src/app.js';
import { migrate } from '../src/migrate.js';
import { seed } from '../src/seed.js';
import { PostgresOffers } from '../src/modules/offers/repository.js';
import { PostgresReservations } from '../src/modules/reservations/repository.js';

const connectionString = process.env.CATALOG_TEST_DATABASE_URL;
if (!connectionString || !new URL(connectionString).pathname.endsWith('_test')) {
  throw new Error('Integration requires an isolated CATALOG_TEST_DATABASE_URL ending in _test. Never use the demo DB.');
}

const pool = new Pool({ connectionString, connectionTimeoutMillis: 2000, query_timeout: 5000, max: 12 });
const tokens = createTokenService('catalog-integration-test-secret-32-bytes');
const internalToken = 'catalog-integration-internal-token';

let nowMs = Date.parse('2026-11-29T10:30:00.000Z');
const clock: Clock = { now: () => new Date(nowMs) };

function buildApp(afterReserveDelayMs = 0) {
  return createCatalogApp({
    offers: new PostgresOffers(pool),
    reservations: new PostgresReservations(pool),
    tokens,
    internalToken,
    afterReserveDelayMs,
    clock,
    healthCheck: async () => { await pool.query('SELECT 1'); },
    logger: () => {},
  });
}

async function createPublishedOffer(merchantId: string, totalQuantity: number) {
  const token = await tokens.sign({ userId: merchantId, roles: ['BUYER', 'MERCHANT'] });
  const app = buildApp();
  const created = await request(app)
    .post('/api/v1/offers')
    .auth(token, { type: 'bearer' })
    .send({
      title: `Offer-${randomUUID().slice(0, 8)}`,
      description: 'Integration offer',
      originalPrice: 60000,
      price: 30000,
      totalQuantity,
      saleStartAt: '2026-11-29T10:00:00.000Z',
      pickupStartAt: '2026-11-29T12:00:00.000Z',
      pickupEndAt: '2026-11-29T14:00:00.000Z',
    })
    .expect(201);
  const offerId = created.body.data.id as string;
  await request(app).put(`/api/v1/offers/${offerId}/publication`).auth(token, { type: 'bearer' }).expect(200);
  return { offerId, token };
}

beforeAll(async () => {
  await migrate(pool);
});

beforeEach(() => {
  nowMs = Date.parse('2026-11-29T10:30:00.000Z');
});

afterAll(async () => {
  await pool.end();
});

describe('Catalog PostgreSQL integration', () => {
  it('allows only one winner when two orderIds compete for the last unit', async () => {
    const merchantId = randomUUID();
    const { offerId } = await createPublishedOffer(merchantId, 1);
    const app = buildApp();

    const [res1, res2] = await Promise.all([
      request(app)
        .put(`/internal/reservations/${randomUUID()}`)
        .set('X-Service-Token', internalToken)
        .send({ offerId, buyerId: randomUUID(), quantity: 1 }),
      request(app)
        .put(`/internal/reservations/${randomUUID()}`)
        .set('X-Service-Token', internalToken)
        .send({ offerId, buyerId: randomUUID(), quantity: 1 }),
    ]);

    expect([res1.status, res2.status].sort()).toEqual([200, 409]);
    const loser = res1.status === 409 ? res1 : res2;
    expect(loser.body.error.code).toBe('OUT_OF_STOCK');

    const row = await pool.query<{ remaining: number }>('SELECT remaining_quantity AS remaining FROM offers WHERE id = $1', [offerId]);
    expect(row.rows[0]?.remaining).toBe(0);
  });

  it('handles simultaneous identical allocations for the same orderId without double decrementing stock', async () => {
    const merchantId = randomUUID();
    const buyerId = randomUUID();
    const orderId = randomUUID();
    const { offerId } = await createPublishedOffer(merchantId, 3);
    const app = buildApp();

    const [res1, res2] = await Promise.all([
      request(app)
        .put(`/internal/reservations/${orderId}`)
        .set('X-Service-Token', internalToken)
        .send({ offerId, buyerId, quantity: 2 }),
      request(app)
        .put(`/internal/reservations/${orderId}`)
        .set('X-Service-Token', internalToken)
        .send({ offerId, buyerId, quantity: 2 }),
    ]);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(res1.body.data).toEqual(res2.body.data);

    const offerRow = await pool.query<{ remaining: number }>('SELECT remaining_quantity AS remaining FROM offers WHERE id = $1', [offerId]);
    expect(offerRow.rows[0]?.remaining).toBe(1);
    const countRow = await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM reservations WHERE order_id = $1', [orderId]);
    expect(countRow.rows[0]?.count).toBe(1);
  });

  it('rolls back losing concurrent allocation with mismatched payload on the same orderId', async () => {
    const merchantId = randomUUID();
    const offerA = await createPublishedOffer(merchantId, 3);
    const offerB = await createPublishedOffer(merchantId, 3);
    const orderId = randomUUID();
    const buyerId = randomUUID();
    const app = buildApp();

    const [resA, resB] = await Promise.all([
      request(app)
        .put(`/internal/reservations/${orderId}`)
        .set('X-Service-Token', internalToken)
        .send({ offerId: offerA.offerId, buyerId, quantity: 1 }),
      request(app)
        .put(`/internal/reservations/${orderId}`)
        .set('X-Service-Token', internalToken)
        .send({ offerId: offerB.offerId, buyerId, quantity: 1 }),
    ]);

    expect([resA.status, resB.status].sort()).toEqual([200, 409]);
    const loser = resA.status === 409 ? resA : resB;
    expect(loser.body.error.code).toBe('RESERVATION_PAYLOAD_MISMATCH');

    const winnerOfferId = resA.status === 200 ? offerA.offerId : offerB.offerId;
    const loserOfferId = resA.status === 200 ? offerB.offerId : offerA.offerId;
    const winnerRow = await pool.query<{ remaining: number }>('SELECT remaining_quantity AS remaining FROM offers WHERE id = $1', [winnerOfferId]);
    const loserRow = await pool.query<{ remaining: number }>('SELECT remaining_quantity AS remaining FROM offers WHERE id = $1', [loserOfferId]);
    expect(winnerRow.rows[0]?.remaining).toBe(2);
    expect(loserRow.rows[0]?.remaining).toBe(3);
  });

  it('rolls back all stock/reservation changes when an unexpected error happens inside transaction', async () => {
    const merchantId = randomUUID();
    const { offerId } = await createPublishedOffer(merchantId, 4);
    const orderId = randomUUID();

    const failingRepo = new PostgresReservations(pool, {
      beforeInsert: () => {
        throw new Error('Simulated crash inside transaction');
      },
    });

    await expect(
      failingRepo.allocate(
        { orderId, offerId, buyerId: randomUUID(), quantity: 2 },
        'fingerprint',
        clock.now(),
      ),
    ).rejects.toThrow('Simulated crash inside transaction');

    const offerRow = await pool.query<{ remaining: number }>('SELECT remaining_quantity AS remaining FROM offers WHERE id = $1', [offerId]);
    expect(offerRow.rows[0]?.remaining).toBe(4);
    const resRow = await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM reservations WHERE order_id = $1', [orderId]);
    expect(resRow.rows[0]?.count).toBe(0);
  });

  it('releases stock exactly once under concurrent releases and after cutoff, then blocks re-allocation', async () => {
    const merchantId = randomUUID();
    const buyerId = randomUUID();
    const orderId = randomUUID();
    const { offerId } = await createPublishedOffer(merchantId, 4);
    const app = buildApp();

    const alloc = await request(app)
      .put(`/internal/reservations/${orderId}`)
      .set('X-Service-Token', internalToken)
      .send({ offerId, buyerId, quantity: 3 })
      .expect(200);

    // Move past pickupStartAt: replay allocate still succeeds; concurrent release adds stock only once.
    nowMs = Date.parse('2026-11-29T13:00:00.000Z');
    const replay = await request(app)
      .put(`/internal/reservations/${orderId}`)
      .set('X-Service-Token', internalToken)
      .send({ offerId, buyerId, quantity: 3 })
      .expect(200);
    expect(replay.body.data).toEqual(alloc.body.data);

    const [rel1, rel2] = await Promise.all([
      request(app).put(`/internal/reservations/${orderId}/release`).set('X-Service-Token', internalToken).send({}),
      request(app).put(`/internal/reservations/${orderId}/release`).set('X-Service-Token', internalToken).send({}),
    ]);
    expect(rel1.status).toBe(200);
    expect(rel2.status).toBe(200);
    expect(rel1.body.data).toEqual({ orderId, state: 'RELEASED' });
    expect(rel2.body.data).toEqual({ orderId, state: 'RELEASED' });

    const offerRow = await pool.query<{ remaining: number }>('SELECT remaining_quantity AS remaining FROM offers WHERE id = $1', [offerId]);
    expect(offerRow.rows[0]?.remaining).toBe(4);

    const afterRelease = await request(app)
      .put(`/internal/reservations/${orderId}`)
      .set('X-Service-Token', internalToken)
      .send({ offerId, buyerId, quantity: 3 })
      .expect(409);
    expect(afterRelease.body.error.code).toBe('RESERVATION_RELEASED');
  });

  it('matches runtime Offer and AllocationSnapshot responses to dereferenced OpenAPI schemas', async () => {
    const spec: unknown = await SwaggerParser.dereference(fileURLToPath(new URL('../openapi.yaml', import.meta.url)));
    if (!isRecord(spec) || !isRecord(spec.components) || !isRecord(spec.components.schemas)) {
      throw new Error('Catalog schemas missing.');
    }
    const ajv = new Ajv({ strict: false, allErrors: true });
    formats.default(ajv);
    const validateOffer = ajv.compile(spec.components.schemas.Offer as object);
    const validateSnapshot = ajv.compile(spec.components.schemas.AllocationSnapshot as object);

    const merchantId = randomUUID();
    const { offerId } = await createPublishedOffer(merchantId, 5);
    const app = buildApp();

    const offerRes = await request(app).get(`/api/v1/offers/${offerId}`).expect(200);
    expect(validateOffer(offerRes.body.data), JSON.stringify(validateOffer.errors)).toBe(true);
    expect(offerRes.body.meta.requestId).toBe(offerRes.headers['x-request-id']);

    const allocRes = await request(app)
      .put(`/internal/reservations/${randomUUID()}`)
      .set('X-Service-Token', internalToken)
      .send({ offerId, buyerId: randomUUID(), quantity: 2 })
      .expect(200);
    expect(validateSnapshot(allocRes.body.data), JSON.stringify(validateSnapshot.errors)).toBe(true);
  });

  it('reruns migrations and demo seed without overwriting existing offer stock, price, or timestamps', async () => {
    await seed(pool, clock);
    const fixtures = JSON.parse(await readFile(new URL('../../../fixtures/demo-accounts.json', import.meta.url), 'utf8')) as { id: string; roles: string[] }[];
    const merchants = fixtures.filter(item => item.roles.includes('MERCHANT'));
    expect(merchants.length).toBeGreaterThanOrEqual(2);

    const demoId = 'aaaa1111-1111-4111-8111-111111111111';
    const before = await pool.query<{ remaining: number; saleStartAt: Date }>(
      'SELECT remaining_quantity AS remaining, sale_start_at AS "saleStartAt" FROM offers WHERE id = $1',
      [demoId],
    );
    expect(before.rows[0]).toBeDefined();

    await pool.query('UPDATE offers SET remaining_quantity = 2 WHERE id = $1', [demoId]);
    nowMs = Date.parse('2026-12-01T10:00:00.000Z');
    await Promise.all([migrate(pool), migrate(pool)]);
    await seed(pool, clock);

    const after = await pool.query<{ remaining: number; saleStartAt: Date }>(
      'SELECT remaining_quantity AS remaining, sale_start_at AS "saleStartAt" FROM offers WHERE id = $1',
      [demoId],
    );
    expect(after.rows[0]?.remaining).toBe(2);
    expect(after.rows[0]?.saleStartAt.toISOString()).toBe(before.rows[0]?.saleStartAt.toISOString());
  });
});
