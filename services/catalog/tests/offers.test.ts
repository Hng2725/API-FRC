import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTokenService, type Clock } from '@frc/common';
import { createCatalogApp } from '../src/app.js';
import { MemoryOffers, MemoryReservations } from './helpers.js';

const secret = 'catalog-offers-unit-test-secret-32-bytes';
const tokens = createTokenService(secret);
const merchantA = randomUUID();
const merchantB = randomUUID();
const buyerId = randomUUID();

let offers: MemoryOffers;
let nowMs: number;
const clock: Clock = { now: () => new Date(nowMs) };

function app() {
  return createCatalogApp({
    offers,
    reservations: new MemoryReservations(offers),
    tokens,
    internalToken: 'internal-test-token',
    healthCheck: async () => {},
    clock,
    logger: () => {},
  });
}

function validOffer(offsetHours = 0) {
  const base = Date.parse('2026-11-29T10:00:00.000Z') + offsetHours * 3600_000;
  return {
    title: 'Rice bowl rescue',
    description: 'Fresh end-of-day meal',
    originalPrice: 50000,
    price: 25000,
    totalQuantity: 5,
    saleStartAt: new Date(base).toISOString(),
    pickupStartAt: new Date(base + 2 * 3600_000).toISOString(),
    pickupEndAt: new Date(base + 4 * 3600_000).toISOString(),
  };
}

async function tokenFor(userId: string, roles: ('BUYER' | 'MERCHANT')[]) {
  return tokens.sign({ userId, roles });
}

beforeEach(() => {
  offers = new MemoryOffers();
  nowMs = Date.parse('2026-11-29T11:00:00.000Z');
});

describe('Catalog public & merchant offers (BR02–BR04)', () => {
  it('enforces BR03 price rules with 422 INVALID_PRICE and rejects non-integer VND with 400', async () => {
    const merchantToken = await tokenFor(merchantA, ['BUYER', 'MERCHANT']);
    const equalPrice = await request(app())
      .post('/api/v1/offers')
      .auth(merchantToken, { type: 'bearer' })
      .send({ ...validOffer(), price: 50000 })
      .expect(422);
    expect(equalPrice.body.error.code).toBe('INVALID_PRICE');

    const zeroPrice = await request(app())
      .post('/api/v1/offers')
      .auth(merchantToken, { type: 'bearer' })
      .send({ ...validOffer(), price: 0 })
      .expect(422);
    expect(zeroPrice.body.error.code).toBe('INVALID_PRICE');

    const overflowPrice = await request(app())
      .post('/api/v1/offers')
      .auth(merchantToken, { type: 'bearer' })
      .send({ ...validOffer(), originalPrice: 2147483648 })
      .expect(422);
    expect(overflowPrice.body.error.code).toBe('INVALID_PRICE');

    await request(app())
      .post('/api/v1/offers')
      .auth(merchantToken, { type: 'bearer' })
      .send({ ...validOffer(), price: 25000.5 })
      .expect(400);
  });

  it('enforces BR04 timestamp ordering with 422 INVALID_OFFER_WINDOW and rejects invalid dates', async () => {
    const merchantToken = await tokenFor(merchantA, ['BUYER', 'MERCHANT']);
    const base = validOffer();
    const reversed = await request(app())
      .post('/api/v1/offers')
      .auth(merchantToken, { type: 'bearer' })
      .send({ ...base, pickupStartAt: base.saleStartAt })
      .expect(422);
    expect(reversed.body.error.code).toBe('INVALID_OFFER_WINDOW');

    const badEnd = await request(app())
      .post('/api/v1/offers')
      .auth(merchantToken, { type: 'bearer' })
      .send({ ...base, pickupEndAt: base.pickupStartAt })
      .expect(422);
    expect(badEnd.body.error.code).toBe('INVALID_OFFER_WINDOW');

    await request(app())
      .post('/api/v1/offers')
      .auth(merchantToken, { type: 'bearer' })
      .send({ ...base, saleStartAt: '2026-02-30T10:00:00Z' })
      .expect(400);
  });

  it('enforces role and ownership (BR02), hides drafts, and blocks mass assignment', async () => {
    const buyerToken = await tokenFor(buyerId, ['BUYER']);
    const tokenA = await tokenFor(merchantA, ['BUYER', 'MERCHANT']);
    const tokenB = await tokenFor(merchantB, ['BUYER', 'MERCHANT']);
    const server = app();

    await request(server).post('/api/v1/offers').auth(buyerToken, { type: 'bearer' }).send(validOffer()).expect(403);
    await request(server)
      .post('/api/v1/offers')
      .auth(tokenA, { type: 'bearer' })
      .send({ ...validOffer(), status: 'PUBLISHED' })
      .expect(400);
    await request(server)
      .post('/api/v1/offers')
      .auth(tokenA, { type: 'bearer' })
      .send({ ...validOffer(), merchantId: merchantB })
      .expect(400);

    const created = await request(server).post('/api/v1/offers').auth(tokenA, { type: 'bearer' }).send(validOffer()).expect(201);
    expect(created.body.data.status).toBe('DRAFT');
    expect(created.body.data.merchantId).toBe(merchantA);
    expect(created.body.data.remainingQuantity).toBe(5);

    const offerId = created.body.data.id as string;
    await request(server).get(`/api/v1/offers/${offerId}`).expect(404);
    const listBefore = await request(server).get('/api/v1/offers').expect(200);
    expect(listBefore.body.data).toEqual([]);

    await request(server).patch(`/api/v1/offers/${offerId}`).auth(tokenB, { type: 'bearer' }).send({ title: 'Hijack' }).expect(404);
    await request(server).put(`/api/v1/offers/${offerId}/publication`).auth(tokenB, { type: 'bearer' }).send({}).expect(404);
  });

  it('patches DRAFT offers consistently, locks PUBLISHED offers, and handles publication cutoff/replay', async () => {
    const tokenA = await tokenFor(merchantA, ['BUYER', 'MERCHANT']);
    const server = app();

    const created = await request(server).post('/api/v1/offers').auth(tokenA, { type: 'bearer' }).send(validOffer()).expect(201);
    const offerId = created.body.data.id as string;

    const patched = await request(server)
      .patch(`/api/v1/offers/${offerId}`)
      .auth(tokenA, { type: 'bearer' })
      .send({ totalQuantity: 12, price: 20000 })
      .expect(200);
    expect(patched.body.data.totalQuantity).toBe(12);
    expect(patched.body.data.remainingQuantity).toBe(12);
    expect(patched.body.data.price).toBe(20000);

    await request(server).patch(`/api/v1/offers/${offerId}`).auth(tokenA, { type: 'bearer' }).send({ price: 60000 }).expect(422);
    await request(server).patch(`/api/v1/offers/${offerId}`).auth(tokenA, { type: 'bearer' }).send({}).expect(400);

    const published = await request(server).put(`/api/v1/offers/${offerId}/publication`).auth(tokenA, { type: 'bearer' }).send({}).expect(200);
    expect(published.body.data.status).toBe('PUBLISHED');

    const immutable = await request(server).patch(`/api/v1/offers/${offerId}`).auth(tokenA, { type: 'bearer' }).send({ title: 'Too late' }).expect(409);
    expect(immutable.body.error.code).toBe('OFFER_IMMUTABLE');

    // Replay publish after pickupStartAt still returns the existing PUBLISHED offer.
    nowMs = Date.parse('2026-11-29T13:00:00.000Z');
    const replayed = await request(server).put(`/api/v1/offers/${offerId}/publication`).auth(tokenA, { type: 'bearer' }).expect(200);
    expect(replayed.body.data.id).toBe(offerId);

    // A DRAFT past pickupStartAt cannot be newly published.
    const lateDraft = await request(server).post('/api/v1/offers').auth(tokenA, { type: 'bearer' }).send(validOffer()).expect(201);
    const latePublish = await request(server)
      .put(`/api/v1/offers/${lateDraft.body.data.id}/publication`)
      .auth(tokenA, { type: 'bearer' })
      .expect(409);
    expect(latePublish.body.error.code).toBe('OFFER_NOT_AVAILABLE');
  });

  it('lists published offers with pagination even when sold out or past window', async () => {
    const tokenA = await tokenFor(merchantA, ['BUYER', 'MERCHANT']);
    const server = app();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const created = await request(server).post('/api/v1/offers').auth(tokenA, { type: 'bearer' }).send(validOffer(i)).expect(201);
      await request(server).put(`/api/v1/offers/${created.body.data.id}/publication`).auth(tokenA, { type: 'bearer' }).expect(200);
      ids.push(created.body.data.id as string);
    }
    const stored = offers.records.get(ids[0]!);
    if (stored) stored.remainingQuantity = 0;

    nowMs = Date.parse('2026-11-30T10:00:00.000Z');
    const page1 = await request(server).get('/api/v1/offers?page=1&pageSize=2').expect(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.meta.total).toBe(3);
    expect(page1.body.meta.page).toBe(1);
    expect(page1.body.meta.pageSize).toBe(2);

    const page2 = await request(server).get('/api/v1/offers?page=2&pageSize=2').expect(200);
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.data[0].remainingQuantity).toBe(0);
  });
});
