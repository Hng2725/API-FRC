import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { sendSuccess } from '@frc/common';
import { reconcilePendingOrders } from '../src/modules/placement/reconciler.js';
import { OrderDispatcher } from '../src/workers/dispatcher.js';
import {
  buildSnapshot,
  createFakeClock,
  createTestOrderApp,
  FakeCatalogClient,
  InMemoryOrderStore,
  signBuyerToken,
} from './helpers.js';

describe('Placement reconciler, dispatcher, and lifecycle mounting', () => {
  it('reconciles only PENDING orders and never re-allocates CANCEL_PENDING/CANCELLED/PICKED_UP/CONFIRMED/FAILED', async () => {
    const store = new InMemoryOrderStore();
    const catalog = new FakeCatalogClient();
    const { clock } = createFakeClock();
    const buyerId = randomUUID();
    const offerId = randomUUID();

    const pendingConfirmId = randomUUID();
    const pendingFailId = randomUUID();
    const pendingUnknownId = randomUUID();

    for (const id of [pendingConfirmId, pendingFailId, pendingUnknownId]) {
      store.seed({
        id,
        buyerId,
        offerId,
        quantity: 1,
        status: 'PENDING',
        snapshot: null,
        failure: null,
        cancellationAcceptedAt: null,
        createdAt: '2026-11-29T10:00:00.000Z',
        updatedAt: '2026-11-29T10:00:00.000Z',
      });
    }

    for (const status of ['CONFIRMED', 'CANCEL_PENDING', 'CANCELLED', 'PICKED_UP'] as const) {
      const id = randomUUID();
      store.seed({
        id,
        buyerId,
        offerId,
        quantity: 1,
        status,
        snapshot: buildSnapshot({ orderId: id, offerId, buyerId, quantity: 1 }),
        failure: null,
        cancellationAcceptedAt: status === 'CANCEL_PENDING' || status === 'CANCELLED' ? '2026-11-29T10:15:00.000Z' : null,
        createdAt: '2026-11-29T10:00:00.000Z',
        updatedAt: '2026-11-29T10:15:00.000Z',
      });
    }

    const failedId = randomUUID();
    store.seed({
      id: failedId,
      buyerId,
      offerId,
      quantity: 1,
      status: 'FAILED',
      snapshot: null,
      failure: { httpStatus: 409, code: 'OUT_OF_STOCK', message: 'Empty' },
      cancellationAcceptedAt: null,
      createdAt: '2026-11-29T10:00:00.000Z',
      updatedAt: '2026-11-29T10:00:01.000Z',
    });

    catalog.onAllocate = input => {
      if (input.orderId === pendingConfirmId) return { kind: 'allocated', snapshot: buildSnapshot(input) };
      if (input.orderId === pendingFailId) {
        return { kind: 'rejected', error: { httpStatus: 409, code: 'OFFER_NOT_AVAILABLE', message: 'Closed' } };
      }
      return { kind: 'unknown', reason: 'upstream_unavailable' };
    };

    await reconcilePendingOrders({ repository: store, catalog, clock, logger: () => {} }, 50);

    expect(catalog.allocateCalls.map(c => c.orderId).sort()).toEqual(
      [pendingConfirmId, pendingFailId, pendingUnknownId].sort(),
    );
    expect((await store.findById(pendingConfirmId))?.status).toBe('CONFIRMED');
    expect((await store.findById(pendingFailId))?.status).toBe('FAILED');
    expect((await store.findById(pendingUnknownId))?.status).toBe('PENDING');

    // Repeated ticks with unknown keep PENDING (never turn unknown into FAILED)
    await reconcilePendingOrders({ repository: store, catalog, clock, logger: () => {} }, 50);
    expect((await store.findById(pendingUnknownId))?.status).toBe('PENDING');
  });

  it('does not overwrite an order whose state changed concurrently while allocation was in flight', async () => {
    const store = new InMemoryOrderStore();
    const catalog = new FakeCatalogClient();
    const { clock } = createFakeClock();
    const buyerId = randomUUID();
    const offerId = randomUUID();
    const orderId = randomUUID();

    store.seed({
      id: orderId,
      buyerId,
      offerId,
      quantity: 1,
      status: 'PENDING',
      snapshot: null,
      failure: null,
      cancellationAcceptedAt: null,
      createdAt: '2026-11-29T10:00:00.000Z',
      updatedAt: '2026-11-29T10:00:00.000Z',
    });

    catalog.onAllocate = input => {
      // Simulate another operation transitioning the row before worker finishes
      const entry = store.rows.get(orderId)!;
      entry.order = {
        ...entry.order,
        status: 'CANCELLED',
        snapshot: buildSnapshot(input),
        cancellationAcceptedAt: '2026-11-29T10:20:00.000Z',
      };
      return { kind: 'allocated', snapshot: buildSnapshot(input) };
    };

    await reconcilePendingOrders({ repository: store, catalog, clock, logger: () => {} }, 50);
    expect((await store.findById(orderId))?.status).toBe('CANCELLED');
  });

  it('dispatcher avoids overlapping ticks, isolates branch failures, caps batch at 50, and drains on stop', async () => {
    let releaseFirstTick!: () => void;
    const firstTickGate = new Promise<void>(resolve => { releaseFirstTick = resolve; });
    const calls: string[] = [];
    const seenLimits: number[] = [];

    const dispatcher = new OrderDispatcher({
      intervalMs: 1000,
      batchLimit: 100, // should be capped at 50
      logger: () => {},
      reconcilePlacement: async limit => {
        seenLimits.push(limit);
        calls.push('placement-start');
        if (calls.filter(c => c === 'placement-start').length === 1) {
          await firstTickGate;
          throw new Error('Placement transient error');
        }
      },
      reconcileCancellations: async limit => {
        seenLimits.push(limit);
        calls.push('cancellation');
      },
    });

    const first = dispatcher.runOnce();
    // Attempt overlapping tick while first is still running
    const overlapped = await dispatcher.runOnce();
    expect(overlapped).toBe(false);

    const stopPromise = dispatcher.stop();
    releaseFirstTick();

    await expect(first).resolves.toBe(true);
    await stopPromise;

    // Cancellation branch still ran despite placement throwing!
    expect(calls).toEqual(['placement-start', 'cancellation']);
    expect(seenLimits).toEqual([50, 50]);

    // After stop, runOnce does not execute
    expect(await dispatcher.runOnce()).toBe(false);
  });

  it('mounts lifecycle router at /api/v1/orders preserving BUYER authentication', async () => {
    const { app } = createTestOrderApp({
      lifecycle: {
        deps: {
          db: {} as never,
          catalog: new FakeCatalogClient(),
          clock: createFakeClock().clock,
        },
        createRouter: () => {
          const router = Router();
          router.put('/:id/cancellation', (req, res) => {
            sendSuccess(res, { cancelledId: req.params.id, actor: req.actor?.userId });
          });
          router.put('/:id/pickup', (req, res) => {
            sendSuccess(res, { pickedUpId: req.params.id, actor: req.actor?.userId });
          });
          return router;
        },
      },
    });

    const orderId = randomUUID();
    const buyerId = randomUUID();
    const token = await signBuyerToken(buyerId);

    // Auth guard still enforced on lifecycle routes
    await request(app).put(`/api/v1/orders/${orderId}/cancellation`).send({}).expect(401);

    const cancelRes = await request(app)
      .put(`/api/v1/orders/${orderId}/cancellation`)
      .auth(token, { type: 'bearer' })
      .send({})
      .expect(200);
    expect(cancelRes.body.data).toEqual({ cancelledId: orderId, actor: buyerId });

    const pickupRes = await request(app)
      .put(`/api/v1/orders/${orderId}/pickup`)
      .auth(token, { type: 'bearer' })
      .send({})
      .expect(200);
    expect(pickupRes.body.data).toEqual({ pickedUpId: orderId, actor: buyerId });
  });
});
