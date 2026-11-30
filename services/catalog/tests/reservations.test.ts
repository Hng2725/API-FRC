import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTokenService, type Clock } from '@frc/common';
import { createCatalogApp } from '../src/app.js';
import { MemoryOffers, MemoryReservations } from './helpers.js';

const tokens = createTokenService('catalog-reservations-unit-test-secret-32');
const internalToken = 'catalog-internal-test-token';
const merchantId = randomUUID();
const buyerId = randomUUID();

let offers: MemoryOffers;
let reservations: MemoryReservations;
let nowMs: number;
const clock: Clock = { now: () => new Date(nowMs) };

function app(afterReserveDelayMs = 0) {
  return createCatalogApp({
    offers,
    reservations,
    tokens,
    internalToken,
    afterReserveDelayMs,
    healthCheck: async () => {},
    clock,
    logger: () => {},
  });
}

async function seedOffer(status: 'DRAFT' | 'PUBLISHED' = 'PUBLISHED', totalQuantity = 5) {
  const offer = await offers.createDraft({
    id: randomUUID(),
    merchantId,
    title: 'Rescue pack',
    description: 'Unit test pack',
    originalPrice: 50000,
    price: 25000,
    totalQuantity,
    saleStartAt: '2026-11-29T10:00:00.000Z',
    pickupStartAt: '2026-11-29T12:00:00.000Z',
    pickupEndAt: '2026-11-29T14:00:00.000Z',
  });
  if (status === 'PUBLISHED') {
    await offers.publish(offer.id, merchantId, () => {});
  }
  return offers.records.get(offer.id)!;
}

beforeEach(() => {
  offers = new MemoryOffers();
  reservations = new MemoryReservations(offers);
  nowMs = Date.parse('2026-11-29T10:30:00.000Z');
});

describe('Catalog internal reservations (BR05–BR07)', () => {
  it('requires valid X-Service-Token before touching reservations', async () => {
    const orderId = randomUUID();
    await request(app())
      .put(`/internal/reservations/${orderId}`)
      .send({ offerId: randomUUID(), buyerId, quantity: 1 })
      .expect(401);
    await request(app())
      .put(`/internal/reservations/${orderId}`)
      .set('X-Service-Token', 'wrong-token')
      .send({ offerId: randomUUID(), buyerId, quantity: 1 })
      .expect(401);
    expect(reservations.records.size).toBe(0);
  });

  it('rejects missing offer, DRAFT, outside sale window, and insufficient stock', async () => {
    const server = app();
    const missingOrder = randomUUID();
    const missingRes = await request(server)
      .put(`/internal/reservations/${missingOrder}`)
      .set('X-Service-Token', internalToken)
      .send({ offerId: randomUUID(), buyerId, quantity: 1 })
      .expect(404);
    expect(missingRes.body.error.code).toBe('OFFER_NOT_FOUND');

    const draft = await seedOffer('DRAFT', 5);
    const draftRes = await request(server)
      .put(`/internal/reservations/${randomUUID()}`)
      .set('X-Service-Token', internalToken)
      .send({ offerId: draft.id, buyerId, quantity: 1 })
      .expect(409);
    expect(draftRes.body.error.code).toBe('OFFER_NOT_AVAILABLE');

    const pub = await seedOffer('PUBLISHED', 2);
    nowMs = Date.parse('2026-11-29T09:59:59.000Z');
    await request(server)
      .put(`/internal/reservations/${randomUUID()}`)
      .set('X-Service-Token', internalToken)
      .send({ offerId: pub.id, buyerId, quantity: 1 })
      .expect(409);

    nowMs = Date.parse('2026-11-29T12:00:00.000Z');
    await request(server)
      .put(`/internal/reservations/${randomUUID()}`)
      .set('X-Service-Token', internalToken)
      .send({ offerId: pub.id, buyerId, quantity: 1 })
      .expect(409);

    nowMs = Date.parse('2026-11-29T10:30:00.000Z');
    const outOfStock = await request(server)
      .put(`/internal/reservations/${randomUUID()}`)
      .set('X-Service-Token', internalToken)
      .send({ offerId: pub.id, buyerId, quantity: 3 })
      .expect(409);
    expect(outOfStock.body.error.code).toBe('OUT_OF_STOCK');
    expect(pub.remainingQuantity).toBe(2);
  });

  it('allocates atomically, replays snapshot after cutoff/zero stock, and rejects payload mismatch', async () => {
    const offer = await seedOffer('PUBLISHED', 2);
    const orderId = randomUUID();
    const server = app();

    const allocated = await request(server)
      .put(`/internal/reservations/${orderId}`)
      .set('X-Service-Token', internalToken)
      .send({ offerId: offer.id, buyerId, quantity: 2 })
      .expect(200);
    expect(allocated.body.data).toEqual({
      orderId,
      offerId: offer.id,
      buyerId,
      merchantId,
      quantity: 2,
      unitPrice: 25000,
      totalPrice: 50000,
      pickupStartAt: offer.pickupStartAt,
      pickupEndAt: offer.pickupEndAt,
    });
    expect(offer.remainingQuantity).toBe(0);

    // Move past pickupEndAt while stock is 0: identical replay still returns stored snapshot.
    nowMs = Date.parse('2026-11-29T18:00:00.000Z');
    const replayed = await request(server)
      .put(`/internal/reservations/${orderId}`)
      .set('X-Service-Token', internalToken)
      .send({ offerId: offer.id, buyerId, quantity: 2 })
      .expect(200);
    expect(replayed.body.data).toEqual(allocated.body.data);

    const mismatch = await request(server)
      .put(`/internal/reservations/${orderId}`)
      .set('X-Service-Token', internalToken)
      .send({ offerId: offer.id, buyerId, quantity: 1 })
      .expect(409);
    expect(mismatch.body.error.code).toBe('RESERVATION_PAYLOAD_MISMATCH');
  });

  it('releases stock exactly once even after cutoff and blocks re-allocation of RELEASED orderId', async () => {
    const offer = await seedOffer('PUBLISHED', 3);
    const orderId = randomUUID();
    const server = app();

    await request(server)
      .put(`/internal/reservations/${randomUUID()}/release`)
      .set('X-Service-Token', internalToken)
      .expect(404);

    await request(server)
      .put(`/internal/reservations/${orderId}`)
      .set('X-Service-Token', internalToken)
      .send({ offerId: offer.id, buyerId, quantity: 2 })
      .expect(200);
    expect(offer.remainingQuantity).toBe(1);

    // Release after pickupStartAt still succeeds (Order already accepted cancellation).
    nowMs = Date.parse('2026-11-29T13:30:00.000Z');
    const rel1 = await request(server)
      .put(`/internal/reservations/${orderId}/release`)
      .set('X-Service-Token', internalToken)
      .send({})
      .expect(200);
    expect(rel1.body.data).toEqual({ orderId, state: 'RELEASED' });
    expect(offer.remainingQuantity).toBe(3);

    const rel2 = await request(server)
      .put(`/internal/reservations/${orderId}/release`)
      .set('X-Service-Token', internalToken)
      .expect(200);
    expect(rel2.body.data).toEqual({ orderId, state: 'RELEASED' });
    expect(offer.remainingQuantity).toBe(3);

    const realloc = await request(server)
      .put(`/internal/reservations/${orderId}`)
      .set('X-Service-Token', internalToken)
      .send({ offerId: offer.id, buyerId, quantity: 2 })
      .expect(409);
    expect(realloc.body.error.code).toBe('RESERVATION_RELEASED');
  });

  it('applies FAULT_AFTER_RESERVE_DELAY_MS after allocation commit and on replay', async () => {
    const offer = await seedOffer('PUBLISHED', 4);
    const orderId = randomUUID();
    const server = app(60);

    const start1 = Date.now();
    await request(server)
      .put(`/internal/reservations/${orderId}`)
      .set('X-Service-Token', internalToken)
      .send({ offerId: offer.id, buyerId, quantity: 1 })
      .expect(200);
    expect(Date.now() - start1).toBeGreaterThanOrEqual(45);
    expect(offer.remainingQuantity).toBe(3);

    const start2 = Date.now();
    await request(server)
      .put(`/internal/reservations/${orderId}`)
      .set('X-Service-Token', internalToken)
      .send({ offerId: offer.id, buyerId, quantity: 1 })
      .expect(200);
    expect(Date.now() - start2).toBeGreaterThanOrEqual(45);
    expect(offer.remainingQuantity).toBe(3);
  });
});
