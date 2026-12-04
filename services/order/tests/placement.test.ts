import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import SwaggerParser from '@apidevtools/swagger-parser';
import { Ajv } from 'ajv';
import formats from 'ajv-formats';
import { isRecord } from '@frc/common';
import { computeOrderRequestHash } from '../src/modules/placement/dto.js';
import { reconcilePendingOrders } from '../src/modules/placement/reconciler.js';
import {
  buildSnapshot,
  createFakeClock,
  createTestOrderApp,
  FakeCatalogClient,
  InMemoryOrderStore,
  signBuyerToken,
} from './helpers.js';

describe('Order placement (POST /api/v1/orders)', () => {
  it('rejects missing/invalid Idempotency-Key, invalid quantity, and unexpected fields before creating PENDING', async () => {
    const store = new InMemoryOrderStore();
    const catalog = new FakeCatalogClient();
    const { app } = createTestOrderApp({ store, catalog });
    const token = await signBuyerToken();
    const offerId = randomUUID();

    // Missing Idempotency-Key
    await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .send({ offerId, quantity: 1 })
      .expect(400);

    // Blank / overly long Idempotency-Key
    await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', '   ')
      .send({ offerId, quantity: 1 })
      .expect(400);

    await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', 'x'.repeat(129))
      .send({ offerId, quantity: 1 })
      .expect(400);

    // BR06 invalid quantity
    for (const badQty of [0, -1, 1.5, '2', 2_147_483_648]) {
      const res = await request(app)
        .post('/api/v1/orders')
        .auth(token, { type: 'bearer' })
        .set('Idempotency-Key', `bad-qty-${String(badQty)}`)
        .send({ offerId, quantity: badQty })
        .expect(400);
      expect(res.body.error.code).toBe('INVALID_QUANTITY');
    }

    // Unexpected fields (buyerId, unitPrice, status)
    await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', 'extra-field')
      .send({ offerId, quantity: 1, buyerId: randomUUID() })
      .expect(400);

    await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', 'extra-price')
      .send({ offerId, quantity: 1, unitPrice: 1 })
      .expect(400);

    expect(store.rows.size).toBe(0);
    expect(catalog.allocateCalls).toHaveLength(0);
  });

  it('persists PENDING before calling Catalog, returns 201 CONFIRMED, and replays 200 on same key/body including canonicalized UUID', async () => {
    const store = new InMemoryOrderStore();
    const catalog = new FakeCatalogClient();
    const buyerId = randomUUID();
    const offerId = randomUUID();
    let seenStatusDuringCatalogCall: string | undefined;

    catalog.onAllocate = async input => {
      const inDb = await store.findById(input.orderId);
      seenStatusDuringCatalogCall = inDb?.status;
      return { kind: 'allocated', snapshot: buildSnapshot(input) };
    };

    const { app } = createTestOrderApp({ store, catalog });
    const token = await signBuyerToken(buyerId);

    const first = await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', 'same-key-1')
      .send({ offerId: offerId.toUpperCase(), quantity: 2 })
      .expect(201);

    expect(seenStatusDuringCatalogCall).toBe('PENDING');
    expect(first.body.data.status).toBe('CONFIRMED');
    expect(first.body.data.buyerId).toBe(buyerId);
    expect(first.body.data.offerId).toBe(offerId);
    expect(first.body.data.snapshot.totalPrice).toBe(50000);

    const replay = await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', 'same-key-1')
      .send({ offerId: offerId.toLowerCase(), quantity: 2 })
      .expect(200);

    expect(replay.body.data.id).toBe(first.body.data.id);
    expect(replay.body.data.status).toBe('CONFIRMED');
    expect(catalog.allocateCalls).toHaveLength(1);
  });

  it('rejects same Idempotency-Key with different body as 409 IDEMPOTENCY_KEY_REUSED without calling Catalog', async () => {
    const store = new InMemoryOrderStore();
    const catalog = new FakeCatalogClient();
    const { app } = createTestOrderApp({ store, catalog });
    const token = await signBuyerToken();
    const offerId = randomUUID();

    await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', 'key-reuse')
      .send({ offerId, quantity: 1 })
      .expect(201);

    const conflict = await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', 'key-reuse')
      .send({ offerId, quantity: 2 })
      .expect(409);

    expect(conflict.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(catalog.allocateCalls).toHaveLength(1);
  });

  it('persists business rejection as FAILED and replays stored error without calling Catalog again', async () => {
    const store = new InMemoryOrderStore();
    const catalog = new FakeCatalogClient();
    catalog.onAllocate = () => ({
      kind: 'rejected',
      error: { httpStatus: 409, code: 'OUT_OF_STOCK', message: 'Insufficient remaining quantity.' },
    });

    const { app } = createTestOrderApp({ store, catalog });
    const token = await signBuyerToken();
    const offerId = randomUUID();

    const first = await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', 'reject-1')
      .send({ offerId, quantity: 5 })
      .expect(409);

    expect(first.body.error.code).toBe('OUT_OF_STOCK');

    const replay = await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', 'reject-1')
      .send({ offerId, quantity: 5 })
      .expect(409);

    expect(replay.body.error.code).toBe('OUT_OF_STOCK');
    expect(catalog.allocateCalls).toHaveLength(1);

    const list = await request(app).get('/api/v1/orders').auth(token, { type: 'bearer' }).expect(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].status).toBe('FAILED');
    expect(list.body.data[0].failure.code).toBe('OUT_OF_STOCK');
  });

  it('keeps PENDING and returns 202 + Location on unknown outcomes, never calling release', async () => {
    const store = new InMemoryOrderStore();
    const catalog = new FakeCatalogClient();
    catalog.onAllocate = () => ({ kind: 'unknown', reason: 'upstream_timeout' });

    const { app } = createTestOrderApp({ store, catalog });
    const token = await signBuyerToken();
    const offerId = randomUUID();

    const res = await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', 'timeout-1')
      .send({ offerId, quantity: 1 })
      .expect(202);

    const orderId = res.body.data.id as string;
    expect(res.headers.location).toBe(`/api/v1/orders/${orderId}`);
    expect(res.body.data.status).toBe('PENDING');
    expect(catalog.releaseCalls).toHaveLength(0);

    const replay = await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', 'timeout-1')
      .send({ offerId, quantity: 1 })
      .expect(202);

    expect(replay.body.data.id).toBe(orderId);
    expect(replay.headers.location).toBe(`/api/v1/orders/${orderId}`);
  });

  it('replays terminal and pending lifecycle states accurately without mutating state', async () => {
    const store = new InMemoryOrderStore();
    const catalog = new FakeCatalogClient();
    const buyerId = randomUUID();
    const offerId = randomUUID();
    const hash = computeOrderRequestHash({ offerId, quantity: 1 });

    const cases: { status: 'PICKED_UP' | 'CANCELLED' | 'CANCEL_PENDING'; expectedHttp: number }[] = [
      { status: 'PICKED_UP', expectedHttp: 200 },
      { status: 'CANCELLED', expectedHttp: 200 },
      { status: 'CANCEL_PENDING', expectedHttp: 202 },
    ];

    const { app } = createTestOrderApp({ store, catalog });
    const token = await signBuyerToken(buyerId);

    for (const item of cases) {
      const id = randomUUID();
      const key = `replay-${item.status}`;
      store.seed(
        {
          id,
          buyerId,
          offerId,
          quantity: 1,
          status: item.status,
          snapshot: buildSnapshot({ orderId: id, offerId, buyerId, quantity: 1 }),
          failure: null,
          cancellationAcceptedAt: item.status === 'PICKED_UP' ? null : '2026-11-29T10:40:00.000Z',
          createdAt: '2026-11-29T10:00:00.000Z',
          updatedAt: '2026-11-29T10:40:00.000Z',
        },
        key,
        hash,
      );

      const res = await request(app)
        .post('/api/v1/orders')
        .auth(token, { type: 'bearer' })
        .set('Idempotency-Key', key)
        .send({ offerId, quantity: 1 })
        .expect(item.expectedHttp);

      expect(res.body.data.id).toBe(id);
      expect(res.body.data.status).toBe(item.status);
      if (item.expectedHttp === 202) {
        expect(res.headers.location).toBe(`/api/v1/orders/${id}`);
      }
    }
    expect(catalog.allocateCalls).toHaveLength(0);
  });

  it('keeps PENDING and recovers via reconciler when Order DB confirm fails after Catalog commit', async () => {
    const store = new InMemoryOrderStore();
    const catalog = new FakeCatalogClient();
    const { clock } = createFakeClock();
    const buyerId = randomUUID();
    const offerId = randomUUID();

    store.failNextConfirmWith = new Error('Simulated transient DB write failure');

    const { app } = createTestOrderApp({ store, catalog, clock });
    const token = await signBuyerToken(buyerId);

    const first = await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', 'db-glitch-1')
      .send({ offerId, quantity: 2 })
      .expect(202);

    const orderId = first.body.data.id as string;
    expect(first.body.data.status).toBe('PENDING');
    expect(catalog.releaseCalls).toHaveLength(0);

    // Reconciler replays allocation with same orderId and transitions PENDING -> CONFIRMED
    await reconcilePendingOrders({ repository: store, catalog, clock, logger: () => {} }, 50);

    const detail = await request(app).get(`/api/v1/orders/${orderId}`).auth(token, { type: 'bearer' }).expect(200);
    expect(detail.body.data.status).toBe('CONFIRMED');
    expect(detail.body.data.snapshot.orderId).toBe(orderId);
    expect(catalog.allocateCalls.map(c => c.orderId)).toEqual([orderId, orderId]);
    expect(store.rows.size).toBe(1);
  });

  it('matches runtime responses for placement and queries against dereferenced OpenAPI 3.0.3 schemas', async () => {
    const spec: unknown = await SwaggerParser.dereference(fileURLToPath(new URL('../openapi.yaml', import.meta.url)));
    if (!isRecord(spec) || !isRecord(spec.components) || !isRecord(spec.components.schemas)) {
      throw new Error('Order OpenAPI schemas missing.');
    }
    const ajv = new Ajv({ strict: false, allErrors: true });
    formats.default(ajv);
    const validateOrder = ajv.compile(spec.components.schemas.Order as object);
    const validateFailure = ajv.compile(spec.components.schemas.ApiFailure as object);

    const store = new InMemoryOrderStore();
    const catalog = new FakeCatalogClient();
    const { app } = createTestOrderApp({ store, catalog });
    const token = await signBuyerToken();
    const offerId = randomUUID();

    const created = await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', 'schema-confirmed')
      .send({ offerId, quantity: 2 })
      .expect(201);
    expect(validateOrder(created.body.data), JSON.stringify(validateOrder.errors)).toBe(true);

    catalog.onAllocate = () => ({ kind: 'unknown', reason: 'upstream_timeout' });
    const pending = await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', 'schema-pending')
      .send({ offerId, quantity: 1 })
      .expect(202);
    expect(validateOrder(pending.body.data), JSON.stringify(validateOrder.errors)).toBe(true);

    const badQty = await request(app)
      .post('/api/v1/orders')
      .auth(token, { type: 'bearer' })
      .set('Idempotency-Key', 'schema-bad-qty')
      .send({ offerId, quantity: 0 })
      .expect(400);
    expect(validateFailure(badQty.body), JSON.stringify(validateFailure.errors)).toBe(true);

    const missing = await request(app)
      .get(`/api/v1/orders/${randomUUID()}`)
      .auth(token, { type: 'bearer' })
      .expect(404);
    expect(validateFailure(missing.body), JSON.stringify(validateFailure.errors)).toBe(true);
  });
});
