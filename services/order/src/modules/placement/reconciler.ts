import { randomUUID } from 'node:crypto';
import { jsonLogger, type Clock, type Logger } from '@frc/common';
import type { CatalogClient } from '../../contracts.js';
import type { OrderPlacementRepository } from './repository.js';

export const MAX_RECONCILE_BATCH = 50;

export interface PlacementReconcilerDeps {
  repository: OrderPlacementRepository;
  catalog: CatalogClient;
  clock: Clock;
  logger?: Logger;
}

export async function reconcilePendingOrders(deps: PlacementReconcilerDeps, limit: number): Promise<void> {
  const logger = deps.logger ?? jsonLogger;
  const safeLimit = Math.min(Math.max(1, Math.trunc(limit)), MAX_RECONCILE_BATCH);
  const pendingOrders = await deps.repository.listPending(safeLimit);

  for (const order of pendingOrders) {
    if (order.status !== 'PENDING') {
      continue;
    }

    const requestId = randomUUID();
    try {
      const allocation = await deps.catalog.allocate(
        {
          orderId: order.id,
          offerId: order.offerId,
          buyerId: order.buyerId,
          quantity: order.quantity,
        },
        { requestId },
      );

      if (allocation.kind === 'allocated') {
        const confirmed = await deps.repository.confirmPendingOrder(order.id, allocation.snapshot, deps.clock.now());
        if (confirmed) {
          logger({ service: 'order', event: 'placement_reconciled', requestId, orderId: order.id, status: 'CONFIRMED' });
        } else {
          logger({ service: 'order', event: 'placement_reconcile_skipped', requestId, orderId: order.id, reason: 'state_already_changed' });
        }
        continue;
      }

      if (allocation.kind === 'rejected') {
        const failed = await deps.repository.failPendingOrder(order.id, allocation.error, deps.clock.now());
        if (failed) {
          logger({ service: 'order', event: 'placement_reconciled', requestId, orderId: order.id, status: 'FAILED', code: allocation.error.code });
        } else {
          logger({ service: 'order', event: 'placement_reconcile_skipped', requestId, orderId: order.id, reason: 'state_already_changed' });
        }
        continue;
      }

      logger({ service: 'order', event: 'placement_reconcile_pending', requestId, orderId: order.id, reason: allocation.reason });
    } catch (error) {
      logger({
        service: 'order',
        event: 'placement_reconcile_error',
        requestId,
        orderId: order.id,
        errorType: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
}
