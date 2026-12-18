import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildSnapshot, createTestOrderApp, InMemoryOrderStore, signBuyerToken } from './helpers.js';

describe('Order queries (GET /api/v1/orders & GET /api/v1/orders/:id)', () => {
  it('returns only orders owned by the authenticated buyer, sorted by createdAt desc then id desc', async () => {
    const store = new InMemoryOrderStore();
    const buyerA = randomUUID();
    const buyerB = randomUUID();
    const offerId = randomUUID();

    const id1 = '00000000-0000-4000-8000-000000000001';
    const id2 = '00000000-0000-4000-8000-000000000002';
    const id3 = '00000000-0000-4000-8000-000000000003';
    const otherId = '00000000-0000-4000-8000-000000000099';

    store.seed({
      id: id1,
      buyerId: buyerA,
      offerId,
      quantity: 1,
      status: 'PENDING',
      snapshot: null,
      failure: null,
      cancellationAcceptedAt: null,
      createdAt: '2026-11-29T10:00:00.000Z',
      updatedAt: '2026-11-29T10:00:00.000Z',
    });
    store.seed({
      id: id2,
      buyerId: buyerA,
      offerId,
      quantity: 2,
      status: 'CONFIRMED',
      snapshot: buildSnapshot({ orderId: id2, offerId, buyerId: buyerA, quantity: 2 }),
      failure: null,
      cancellationAcceptedAt: null,
      createdAt: '2026-11-29T10:05:00.000Z',
      updatedAt: '2026-11-29T10:05:01.000Z',
    });
    store.seed({
      id: id3,
      buyerId: buyerA,
      offerId,
      quantity: 1,
      status: 'FAILED',
      snapshot: null,
      failure: { httpStatus: 409, code: 'OUT_OF_STOCK', message: 'Insufficient remaining quantity.' },
      cancellationAcceptedAt: null,
      createdAt: '2026-11-29T10:05:00.000Z',
      updatedAt: '2026-11-29T10:05:01.000Z',
    });
    store.seed({
      id: otherId,
      buyerId: buyerB,
      offerId,
      quantity: 3,
      status: 'CONFIRMED',
      snapshot: buildSnapshot({ orderId: otherId, offerId, buyerId: buyerB, quantity: 3 }),
      failure: null,
      cancellationAcceptedAt: null,
      createdAt: '2026-11-29T10:10:00.000Z',
      updatedAt: '2026-11-29T10:10:01.000Z',
    });

    const { app } = createTestOrderApp({ store });
    const tokenA = await signBuyerToken(buyerA);

    const page1 = await request(app)
      .get('/api/v1/orders?page=1&pageSize=2')
      .auth(tokenA, { type: 'bearer' })
      .expect(200);

    expect(page1.body.meta).toMatchObject({ page: 1, pageSize: 2, total: 3 });
    expect(page1.body.data.map((o: { id: string }) => o.id)).toEqual([id3, id2]);
    expect(Object.keys(page1.body.data[0]).sort()).toEqual([
      'buyerId',
      'cancellationAcceptedAt',
      'createdAt',
      'failure',
      'id',
      'offerId',
      'quantity',
      'snapshot',
      'status',
      'updatedAt',
    ]);

    const page2 = await request(app)
      .get('/api/v1/orders?page=2&pageSize=2')
      .auth(tokenA, { type: 'bearer' })
      .expect(200);

    expect(page2.body.meta).toMatchObject({ page: 2, pageSize: 2, total: 3 });
    expect(page2.body.data.map((o: { id: string }) => o.id)).toEqual([id1]);
  });

  it('rejects invalid pagination query parameters and invalid order UUIDs with 400', async () => {
    const { app } = createTestOrderApp();
    const token = await signBuyerToken();

    await request(app).get('/api/v1/orders?page=0').auth(token, { type: 'bearer' }).expect(400);
    await request(app).get('/api/v1/orders?pageSize=101').auth(token, { type: 'bearer' }).expect(400);
    await request(app).get('/api/v1/orders?pageSize=abc').auth(token, { type: 'bearer' }).expect(400);
    await request(app).get('/api/v1/orders/not-a-uuid').auth(token, { type: 'bearer' }).expect(400);
  });

  it('returns 404 when reading another buyer order and 200 for the owner including state/snapshot/failure', async () => {
    const store = new InMemoryOrderStore();
    const buyerA = randomUUID();
    const buyerB = randomUUID();
    const orderId = randomUUID();
    const offerId = randomUUID();

    store.seed({
      id: orderId,
      buyerId: buyerA,
      offerId,
      quantity: 2,
      status: 'FAILED',
      snapshot: null,
      failure: { httpStatus: 409, code: 'OUT_OF_STOCK', message: 'Insufficient remaining quantity.' },
      cancellationAcceptedAt: null,
      createdAt: '2026-11-29T10:00:00.000Z',
      updatedAt: '2026-11-29T10:00:01.000Z',
    });

    const { app } = createTestOrderApp({ store });
    const tokenA = await signBuyerToken(buyerA);
    const tokenB = await signBuyerToken(buyerB);

    const own = await request(app).get(`/api/v1/orders/${orderId}`).auth(tokenA, { type: 'bearer' }).expect(200);
    expect(own.body.data.id).toBe(orderId);
    expect(own.body.data.status).toBe('FAILED');
    expect(own.body.data.failure).toEqual({
      httpStatus: 409,
      code: 'OUT_OF_STOCK',
      message: 'Insufficient remaining quantity.',
    });

    const foreign = await request(app).get(`/api/v1/orders/${orderId}`).auth(tokenB, { type: 'bearer' }).expect(404);
    expect(foreign.body.error.code).toBe('ORDER_NOT_FOUND');
  });

  it('allows merchant accounts with BUYER role to place and view their own orders', async () => {
    const { app } = createTestOrderApp();
    const merchantBuyerId = randomUUID();
    const merchantToken = await signBuyerToken(merchantBuyerId, ['BUYER', 'MERCHANT']);
    const offerId = randomUUID();

    const created = await request(app)
      .post('/api/v1/orders')
      .auth(merchantToken, { type: 'bearer' })
      .set('Idempotency-Key', 'merchant-buy-1')
      .send({ offerId, quantity: 1 })
      .expect(201);

    expect(created.body.data.buyerId).toBe(merchantBuyerId);

    const detail = await request(app)
      .get(`/api/v1/orders/${created.body.data.id}`)
      .auth(merchantToken, { type: 'bearer' })
      .expect(200);
    expect(detail.body.data.id).toBe(created.body.data.id);
  });
});
