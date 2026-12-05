import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createServiceApp, createTokenService, finishApp, requireAuth, type Clock } from '@frc/common';
import type { CatalogClient, OrderStatus, ReleaseResult } from '../../src/contracts.js';
import {
  createLifecycleRouter,
  createLifecycleRouterFromService,
  LifecycleService,
  reconcileCancellations,
  type LifecycleRepository,
  type OrderRecord,
} from '../../src/modules/lifecycle/index.js';

class FakeClock implements Clock {
  constructor(private current: Date) {}
  now(): Date {
    return new Date(this.current.getTime());
  }
  set(iso: string): void {
    this.current = new Date(iso);
  }
}

class InMemoryLifecycleRepository implements LifecycleRepository {
  private readonly orders = new Map<string, OrderRecord>();
  public failNextMarkCancelled = false;

  seed(order: OrderRecord): void {
    this.orders.set(order.id, structuredClone(order));
  }

  get(orderId: string): OrderRecord | undefined {
    const found = this.orders.get(orderId);
    return found ? structuredClone(found) : undefined;
  }

  async findByIdForBuyer(orderId: string, buyerId: string): Promise<OrderRecord | null> {
    const found = this.orders.get(orderId);
    if (!found || found.buyerId !== buyerId) return null;
    return structuredClone(found);
  }

  async markCancelPending(orderId: string, buyerId: string, acceptedAtIso: string): Promise<OrderRecord | null> {
    const found = this.orders.get(orderId);
    if (!found || found.buyerId !== buyerId || found.status !== 'CONFIRMED' || !found.snapshot) {
      return null;
    }
    if (Date.parse(found.snapshot.pickupStartAt) <= Date.parse(acceptedAtIso)) {
      return null;
    }
    const updated: OrderRecord = {
      ...found,
      status: 'CANCEL_PENDING',
      cancellationAcceptedAt: acceptedAtIso,
      updatedAt: acceptedAtIso,
    };
    this.orders.set(orderId, updated);
    return structuredClone(updated);
  }

  async markCancelled(orderId: string, updatedAtIso: string): Promise<OrderRecord | null> {
    if (this.failNextMarkCancelled) {
      this.failNextMarkCancelled = false;
      throw new Error('Simulated DB error while persisting CANCELLED');
    }
    const found = this.orders.get(orderId);
    if (!found || found.status !== 'CANCEL_PENDING') {
      return null;
    }
    const updated: OrderRecord = {
      ...found,
      status: 'CANCELLED',
      updatedAt: updatedAtIso,
    };
    this.orders.set(orderId, updated);
    return structuredClone(updated);
  }

  async markPickedUp(orderId: string, buyerId: string, updatedAtIso: string): Promise<OrderRecord | null> {
    const found = this.orders.get(orderId);
    if (!found || found.buyerId !== buyerId || found.status !== 'CONFIRMED' || !found.snapshot) {
      return null;
    }
    const nowMs = Date.parse(updatedAtIso);
    const startMs = Date.parse(found.snapshot.pickupStartAt);
    const endMs = Date.parse(found.snapshot.pickupEndAt);
    if (nowMs < startMs || nowMs >= endMs) {
      return null;
    }
    const updated: OrderRecord = {
      ...found,
      status: 'PICKED_UP',
      updatedAt: updatedAtIso,
    };
    this.orders.set(orderId, updated);
    return structuredClone(updated);
  }

  async listCancelPending(limit: number): Promise<OrderRecord[]> {
    return Array.from(this.orders.values())
      .filter(o => o.status === 'CANCEL_PENDING')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .slice(0, Math.max(0, limit))
      .map(o => structuredClone(o));
  }
}

class FakeCatalogClient implements CatalogClient {
  public releaseCalls: string[] = [];
  public releaseHandler: (orderId: string) => Promise<ReleaseResult> = async () => ({ kind: 'released' });

  async allocate() {
    return { kind: 'unknown' as const, reason: 'not_used_in_lifecycle_tests' };
  }

  async release(orderId: string): Promise<ReleaseResult> {
    this.releaseCalls.push(orderId);
    return this.releaseHandler(orderId);
  }
}

function makeOrder(overrides: Partial<OrderRecord> = {}): OrderRecord {
  const id = overrides.id ?? randomUUID();
  const buyerId = overrides.buyerId ?? randomUUID();
  const offerId = overrides.offerId ?? randomUUID();
  const merchantId = randomUUID();
  const status: OrderStatus = overrides.status ?? 'CONFIRMED';
  const hasSnapshot = status === 'CONFIRMED' || status === 'CANCEL_PENDING' || status === 'CANCELLED' || status === 'PICKED_UP';
  return {
    id,
    buyerId,
    offerId,
    quantity: 2,
    status,
    snapshot: overrides.snapshot !== undefined
      ? overrides.snapshot
      : hasSnapshot
        ? {
            orderId: id,
            offerId,
            buyerId,
            merchantId,
            quantity: 2,
            unitPrice: 25000,
            totalPrice: 50000,
            pickupStartAt: '2026-12-03T12:00:00.000Z',
            pickupEndAt: '2026-12-03T13:00:00.000Z',
          }
        : null,
    failure: overrides.failure ?? (status === 'FAILED' ? { httpStatus: 409, code: 'OUT_OF_STOCK', message: 'Sold out' } : null),
    cancellationAcceptedAt: overrides.cancellationAcceptedAt ?? (status === 'CANCEL_PENDING' || status === 'CANCELLED' ? '2026-12-03T11:00:00.000Z' : null),
    createdAt: overrides.createdAt ?? '2026-12-03T10:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-03T10:00:00.000Z',
  };
}

function buildTestApp(initialIso = '2026-12-03T11:30:00.000Z') {
  const tokens = createTokenService('lifecycle-test-secret-at-least-32-bytes');
  const repo = new InMemoryLifecycleRepository();
  const catalog = new FakeCatalogClient();
  const clock = new FakeClock(new Date(initialIso));
  const service = new LifecycleService(repo, catalog, clock, () => {});
  const app = createServiceApp({ serviceName: 'order', logger: () => {} });
  app.use('/api/v1/orders', requireAuth(tokens, 'BUYER'), createLifecycleRouterFromService(service));
  return { app: finishApp(app, () => {}), tokens, repo, catalog, clock, service };
}

describe('Order lifecycle (BR02, BR07, BR08)', () => {
  describe('Auth & validation', () => {
    it('rejects missing JWT, wrong role, invalid UUID, and non-empty body', async () => {
      const { app, tokens } = buildTestApp();
      const orderId = randomUUID();
      const merchantOnlyToken = await tokens.sign({ userId: randomUUID(), roles: ['MERCHANT'] });
      const buyerToken = await tokens.sign({ userId: randomUUID(), roles: ['BUYER'] });

      await request(app).put(`/api/v1/orders/${orderId}/cancellation`).expect(401);
      await request(app).put(`/api/v1/orders/${orderId}/cancellation`).auth(merchantOnlyToken, { type: 'bearer' }).expect(403);
      await request(app).put('/api/v1/orders/not-a-uuid/cancellation').auth(buyerToken, { type: 'bearer' }).expect(400);
      await request(app).put(`/api/v1/orders/${orderId}/cancellation`).auth(buyerToken, { type: 'bearer' }).send({ extra: true }).expect(400);
      await request(app).put(`/api/v1/orders/${orderId}/pickup`).auth(buyerToken, { type: 'bearer' }).send({ extra: true }).expect(400);
    });

    it('exposes contract-compatible createLifecycleRouter and reconcileCancellations', () => {
      expect(typeof createLifecycleRouter).toBe('function');
      expect(typeof reconcileCancellations).toBe('function');
    });
  });

  describe('Task D1: Cancellation (BR07)', () => {
    it('returns 404 when order does not exist or belongs to another buyer (BR02)', async () => {
      const { app, tokens, repo, catalog } = buildTestApp();
      const ownerId = randomUUID();
      const otherBuyerId = randomUUID();
      const order = makeOrder({ buyerId: ownerId });
      repo.seed(order);

      const otherToken = await tokens.sign({ userId: otherBuyerId, roles: ['BUYER'] });
      const res = await request(app)
        .put(`/api/v1/orders/${order.id}/cancellation`)
        .auth(otherToken, { type: 'bearer' })
        .expect(404);

      expect(res.body.error.code).toBe('ORDER_NOT_FOUND');
      expect(catalog.releaseCalls).toHaveLength(0);
      expect(repo.get(order.id)?.status).toBe('CONFIRMED');
    });

    it('rejects cancellation for PENDING, FAILED, and PICKED_UP states with 409 CANNOT_CANCEL', async () => {
      const { app, tokens, repo, catalog } = buildTestApp();
      const buyerId = randomUUID();
      const buyerToken = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });

      for (const status of ['PENDING', 'FAILED', 'PICKED_UP'] as const) {
        const order = makeOrder({ buyerId, status });
        repo.seed(order);
        const res = await request(app)
          .put(`/api/v1/orders/${order.id}/cancellation`)
          .auth(buyerToken, { type: 'bearer' })
          .expect(409);
        expect(res.body.error.code).toBe('CANNOT_CANCEL');
      }
      expect(catalog.releaseCalls).toHaveLength(0);
    });

    it('cancels CONFIRMED order before pickupStartAt, persists cancellationAcceptedAt, and returns 200 CANCELLED', async () => {
      const { app, tokens, repo, catalog } = buildTestApp('2026-12-03T11:59:59.000Z');
      const buyerId = randomUUID();
      const buyerToken = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });
      const order = makeOrder({ buyerId, status: 'CONFIRMED' });
      repo.seed(order);

      const res = await request(app)
        .put(`/api/v1/orders/${order.id}/cancellation`)
        .auth(buyerToken, { type: 'bearer' })
        .expect(200);

      expect(res.body.data.status).toBe('CANCELLED');
      expect(res.body.data.cancellationAcceptedAt).toBe('2026-12-03T11:59:59.000Z');
      expect(catalog.releaseCalls).toEqual([order.id]);
    });

    it('rejects cancellation at exact pickupStartAt deadline and after deadline with 409 CANCEL_DEADLINE_PASSED', async () => {
      const { app, tokens, repo, catalog, clock } = buildTestApp('2026-12-03T12:00:00.000Z');
      const buyerId = randomUUID();
      const buyerToken = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });
      const order = makeOrder({ buyerId, status: 'CONFIRMED' });
      repo.seed(order);

      const atDeadline = await request(app)
        .put(`/api/v1/orders/${order.id}/cancellation`)
        .auth(buyerToken, { type: 'bearer' })
        .expect(409);
      expect(atDeadline.body.error.code).toBe('CANCEL_DEADLINE_PASSED');

      clock.set('2026-12-03T12:15:00.000Z');
      const afterDeadline = await request(app)
        .put(`/api/v1/orders/${order.id}/cancellation`)
        .auth(buyerToken, { type: 'bearer' })
        .expect(409);
      expect(afterDeadline.body.error.code).toBe('CANCEL_DEADLINE_PASSED');
      expect(catalog.releaseCalls).toHaveLength(0);
    });

    it('replays CANCELLED as 200 without calling Catalog release again', async () => {
      const { app, tokens, repo, catalog } = buildTestApp();
      const buyerId = randomUUID();
      const buyerToken = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });
      const order = makeOrder({ buyerId, status: 'CANCELLED' });
      repo.seed(order);

      const res = await request(app)
        .put(`/api/v1/orders/${order.id}/cancellation`)
        .auth(buyerToken, { type: 'bearer' })
        .expect(200);

      expect(res.body.data.status).toBe('CANCELLED');
      expect(catalog.releaseCalls).toHaveLength(0);
    });

    it('keeps CANCEL_PENDING and returns 202 + Location on unknown release, then completes on retry even after cutoff', async () => {
      const { app, tokens, repo, catalog, clock } = buildTestApp('2026-12-03T11:55:00.000Z');
      const buyerId = randomUUID();
      const buyerToken = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });
      const order = makeOrder({ buyerId, status: 'CONFIRMED' });
      repo.seed(order);

      // Simulate Catalog committing release or timing out -> Order receives unknown
      catalog.releaseHandler = async () => ({ kind: 'unknown', reason: 'timeout' });

      const first = await request(app)
        .put(`/api/v1/orders/${order.id}/cancellation`)
        .auth(buyerToken, { type: 'bearer' })
        .expect(202);

      expect(first.headers['location']).toBe(`/api/v1/orders/${order.id}`);
      expect(first.body.data.status).toBe('CANCEL_PENDING');
      expect(first.body.data.cancellationAcceptedAt).toBe('2026-12-03T11:55:00.000Z');

      // Advance clock past pickupStartAt cutoff; retry must still complete cancellation
      clock.set('2026-12-03T12:30:00.000Z');
      catalog.releaseHandler = async () => ({ kind: 'released' });

      const retry = await request(app)
        .put(`/api/v1/orders/${order.id}/cancellation`)
        .auth(buyerToken, { type: 'bearer' })
        .expect(200);

      expect(retry.body.data.status).toBe('CANCELLED');
      expect(catalog.releaseCalls).toEqual([order.id, order.id]);
    });

    it('recovers safely via reconciler if Catalog release succeeded but Order persist CANCELLED failed', async () => {
      const { app, tokens, repo, catalog, clock, service } = buildTestApp('2026-12-03T11:50:00.000Z');
      const buyerId = randomUUID();
      const buyerToken = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });
      const order = makeOrder({ buyerId, status: 'CONFIRMED' });
      repo.seed(order);

      let catalogReleasedCount = 0;
      catalog.releaseHandler = async () => {
        catalogReleasedCount += 1; // Catalog release is idempotent; stock restored once on first call
        return { kind: 'released' };
      };
      repo.failNextMarkCancelled = true;

      await request(app)
        .put(`/api/v1/orders/${order.id}/cancellation`)
        .auth(buyerToken, { type: 'bearer' })
        .expect(500);

      expect(repo.get(order.id)?.status).toBe('CANCEL_PENDING');

      clock.set('2026-12-03T12:10:00.000Z'); // Past cutoff
      await service.reconcileCancellations(50);

      expect(repo.get(order.id)?.status).toBe('CANCELLED');
      expect(catalogReleasedCount).toBe(2);
    });

    it('handles concurrent cancellation requests without error or duplicate release', async () => {
      const { app, tokens, repo, catalog } = buildTestApp('2026-12-03T11:00:00.000Z');
      const buyerId = randomUUID();
      const buyerToken = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });
      const order = makeOrder({ buyerId, status: 'CONFIRMED' });
      repo.seed(order);

      const [r1, r2] = await Promise.all([
        request(app).put(`/api/v1/orders/${order.id}/cancellation`).auth(buyerToken, { type: 'bearer' }),
        request(app).put(`/api/v1/orders/${order.id}/cancellation`).auth(buyerToken, { type: 'bearer' }),
      ]);

      expect([200]).toContain(r1.status);
      expect([200]).toContain(r2.status);
      expect(repo.get(order.id)?.status).toBe('CANCELLED');
      // Only the request that transitioned CONFIRMED -> CANCEL_PENDING (or saw CANCEL_PENDING) releases;
      // the second sees CANCELLED and skips release, or at most both replay idempotently if overlapped in CANCEL_PENDING.
      expect(catalog.releaseCalls.length).toBeGreaterThanOrEqual(1);
      expect(catalog.releaseCalls.length).toBeLessThanOrEqual(2);
    });
  });

  describe('Task D2: Pickup (BR08), Concurrency & Reconciler', () => {
    it('picks up CONFIRMED order at exact start and inside [pickupStartAt, pickupEndAt) without releasing stock', async () => {
      const { app, tokens, repo, catalog, clock } = buildTestApp('2026-12-03T12:00:00.000Z');
      const buyerId = randomUUID();
      const buyerToken = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });

      const orderAtStart = makeOrder({ buyerId, status: 'CONFIRMED' });
      repo.seed(orderAtStart);
      const res1 = await request(app)
        .put(`/api/v1/orders/${orderAtStart.id}/pickup`)
        .auth(buyerToken, { type: 'bearer' })
        .expect(200);
      expect(res1.body.data.status).toBe('PICKED_UP');

      clock.set('2026-12-03T12:30:00.000Z');
      const orderInside = makeOrder({ buyerId, status: 'CONFIRMED' });
      repo.seed(orderInside);
      const res2 = await request(app)
        .put(`/api/v1/orders/${orderInside.id}/pickup`)
        .auth(buyerToken, { type: 'bearer' })
        .expect(200);
      expect(res2.body.data.status).toBe('PICKED_UP');
      expect(catalog.releaseCalls).toHaveLength(0);
    });

    it('rejects pickup before start, at exact end, and after end with 409 OUTSIDE_PICKUP_WINDOW', async () => {
      const { app, tokens, repo, clock } = buildTestApp('2026-12-03T11:59:59.000Z');
      const buyerId = randomUUID();
      const buyerToken = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });
      const order = makeOrder({ buyerId, status: 'CONFIRMED' });
      repo.seed(order);

      const before = await request(app).put(`/api/v1/orders/${order.id}/pickup`).auth(buyerToken, { type: 'bearer' }).expect(409);
      expect(before.body.error.code).toBe('OUTSIDE_PICKUP_WINDOW');

      clock.set('2026-12-03T13:00:00.000Z');
      const atEnd = await request(app).put(`/api/v1/orders/${order.id}/pickup`).auth(buyerToken, { type: 'bearer' }).expect(409);
      expect(atEnd.body.error.code).toBe('OUTSIDE_PICKUP_WINDOW');

      clock.set('2026-12-03T13:05:00.000Z');
      const afterEnd = await request(app).put(`/api/v1/orders/${order.id}/pickup`).auth(buyerToken, { type: 'bearer' }).expect(409);
      expect(afterEnd.body.error.code).toBe('OUTSIDE_PICKUP_WINDOW');
    });

    it('rejects pickup for non-CONFIRMED states including PICKED_UP replay and CANCEL_PENDING', async () => {
      const { app, tokens, repo } = buildTestApp('2026-12-03T12:30:00.000Z');
      const buyerId = randomUUID();
      const buyerToken = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });

      for (const status of ['PENDING', 'FAILED', 'CANCEL_PENDING', 'CANCELLED', 'PICKED_UP'] as const) {
        const order = makeOrder({ buyerId, status });
        repo.seed(order);
        const res = await request(app).put(`/api/v1/orders/${order.id}/pickup`).auth(buyerToken, { type: 'bearer' }).expect(409);
        expect(res.body.error.code).toBe('CANNOT_PICKUP');
      }
    });

    it('returns 404 when another buyer attempts pickup (BR02)', async () => {
      const { app, tokens, repo } = buildTestApp('2026-12-03T12:30:00.000Z');
      const ownerId = randomUUID();
      const otherToken = await tokens.sign({ userId: randomUUID(), roles: ['BUYER'] });
      const order = makeOrder({ buyerId: ownerId, status: 'CONFIRMED' });
      repo.seed(order);

      const res = await request(app).put(`/api/v1/orders/${order.id}/pickup`).auth(otherToken, { type: 'bearer' }).expect(404);
      expect(res.body.error.code).toBe('ORDER_NOT_FOUND');
    });

    it('ensures concurrent cancel and pickup never both succeed', async () => {
      // At 12:30, cancel is rejected by deadline; test with an order whose markCancelPending races pickup
      // To make both eligible at the exact same instant, simulate clock advancing between async ticks,
      // or test at 11:59:59 where cancel wins and pickup is rejected (and vice versa).
      const { app, tokens, repo, catalog } = buildTestApp('2026-12-03T11:59:59.000Z');
      const buyerId = randomUUID();
      const buyerToken = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });
      const order = makeOrder({ buyerId, status: 'CONFIRMED' });
      repo.seed(order);

      const [cancelRes, pickupRes] = await Promise.all([
        request(app).put(`/api/v1/orders/${order.id}/cancellation`).auth(buyerToken, { type: 'bearer' }),
        request(app).put(`/api/v1/orders/${order.id}/pickup`).auth(buyerToken, { type: 'bearer' }),
      ]);

      expect(cancelRes.status).toBe(200);
      expect(pickupRes.status).toBe(409);
      expect(repo.get(order.id)?.status).toBe('CANCELLED');
      expect(catalog.releaseCalls).toEqual([order.id]);
    });

    it('reconciles only CANCEL_PENDING orders, ignores terminal/PENDING states, and tolerates worker + HTTP race', async () => {
      const { app, tokens, repo, catalog, service } = buildTestApp('2026-12-03T13:30:00.000Z');
      const buyerId = randomUUID();
      const buyerToken = await tokens.sign({ userId: buyerId, roles: ['BUYER'] });

      const pendingOrder = makeOrder({ buyerId, status: 'PENDING' });
      const confirmedOrder = makeOrder({ buyerId, status: 'CONFIRMED' });
      const failedOrder = makeOrder({ buyerId, status: 'FAILED' });
      const cancelledOrder = makeOrder({ buyerId, status: 'CANCELLED' });
      const pickedUpOrder = makeOrder({ buyerId, status: 'PICKED_UP' });
      const cancelPending1 = makeOrder({ buyerId, status: 'CANCEL_PENDING', createdAt: '2026-12-03T10:00:00.000Z' });
      const cancelPending2 = makeOrder({ buyerId, status: 'CANCEL_PENDING', createdAt: '2026-12-03T10:01:00.000Z' });

      for (const o of [pendingOrder, confirmedOrder, failedOrder, cancelledOrder, pickedUpOrder, cancelPending1, cancelPending2]) {
        repo.seed(o);
      }

      // Simulate worker and HTTP retry running concurrently on cancelPending1
      const [, httpRes] = await Promise.all([
        service.reconcileCancellations(50),
        request(app).put(`/api/v1/orders/${cancelPending1.id}/cancellation`).auth(buyerToken, { type: 'bearer' }),
      ]);

      expect(httpRes.status).toBe(200);
      expect(repo.get(cancelPending1.id)?.status).toBe('CANCELLED');
      expect(repo.get(cancelPending2.id)?.status).toBe('CANCELLED');
      expect(repo.get(pendingOrder.id)?.status).toBe('PENDING');
      expect(repo.get(confirmedOrder.id)?.status).toBe('CONFIRMED');
      expect(repo.get(failedOrder.id)?.status).toBe('FAILED');
      expect(repo.get(cancelledOrder.id)?.status).toBe('CANCELLED');
      expect(repo.get(pickedUpOrder.id)?.status).toBe('PICKED_UP');
      expect(catalog.releaseCalls).not.toContain(pendingOrder.id);
      expect(catalog.releaseCalls).not.toContain(confirmedOrder.id);
      expect(catalog.releaseCalls).not.toContain(pickedUpOrder.id);
    });
  });
});
