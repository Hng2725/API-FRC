import { ApiError, jsonLogger, type Clock, type Logger } from '@frc/common';
import type { CatalogClient } from '../../contracts.js';
import type { LifecycleRepository, OrderRecord } from './types.js';

export interface LifecycleResult {
  statusCode: 200 | 202;
  order: OrderRecord;
  location?: string;
}

export class LifecycleService {
  constructor(
    private readonly repo: LifecycleRepository,
    private readonly catalog: CatalogClient,
    private readonly clock: Clock,
    private readonly logger: Logger = jsonLogger,
  ) {}

  async cancelOrder(orderId: string, buyerId: string): Promise<LifecycleResult> {
    const existing = await this.repo.findByIdForBuyer(orderId, buyerId);
    if (!existing) {
      throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order was not found.');
    }

    if (existing.status === 'CANCELLED') {
      return { statusCode: 200, order: existing };
    }

    if (existing.status === 'CANCEL_PENDING') {
      return this.completeRelease(existing, buyerId);
    }

    if (existing.status !== 'CONFIRMED') {
      throw new ApiError(409, 'CANNOT_CANCEL', 'Only confirmed orders can be cancelled.');
    }

    const snapshot = existing.snapshot;
    if (!snapshot) {
      throw new ApiError(409, 'CANNOT_CANCEL', 'Confirmed order is missing allocation snapshot.');
    }

    const now = this.clock.now();
    const nowMs = now.getTime();
    const pickupStartMs = Date.parse(snapshot.pickupStartAt);
    if (!Number.isFinite(pickupStartMs) || nowMs >= pickupStartMs) {
      throw new ApiError(409, 'CANCEL_DEADLINE_PASSED', 'Order can no longer be cancelled because the pickup window has started.');
    }

    const pending = await this.repo.markCancelPending(orderId, buyerId, now.toISOString());
    if (!pending) {
      const latest = await this.repo.findByIdForBuyer(orderId, buyerId);
      if (!latest) {
        throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order was not found.');
      }
      if (latest.status === 'CANCELLED') {
        return { statusCode: 200, order: latest };
      }
      if (latest.status === 'CANCEL_PENDING') {
        return this.completeRelease(latest, buyerId);
      }
      throw new ApiError(409, 'CANNOT_CANCEL', 'Order can no longer be cancelled in its current state.');
    }

    return this.completeRelease(pending, buyerId);
  }

  async pickupOrder(orderId: string, buyerId: string): Promise<OrderRecord> {
    const existing = await this.repo.findByIdForBuyer(orderId, buyerId);
    if (!existing) {
      throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order was not found.');
    }

    if (existing.status !== 'CONFIRMED') {
      throw new ApiError(409, 'CANNOT_PICKUP', 'Only confirmed orders can be picked up.');
    }

    const snapshot = existing.snapshot;
    if (!snapshot) {
      throw new ApiError(409, 'CANNOT_PICKUP', 'Confirmed order is missing allocation snapshot.');
    }

    const now = this.clock.now();
    const nowMs = now.getTime();
    const startMs = Date.parse(snapshot.pickupStartAt);
    const endMs = Date.parse(snapshot.pickupEndAt);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || nowMs < startMs || nowMs >= endMs) {
      throw new ApiError(409, 'OUTSIDE_PICKUP_WINDOW', 'Order can only be picked up during the scheduled pickup window.');
    }

    const updated = await this.repo.markPickedUp(orderId, buyerId, now.toISOString());
    if (!updated) {
      throw new ApiError(409, 'CANNOT_PICKUP', 'Order can no longer be picked up because its state changed.');
    }

    return updated;
  }

  async reconcileCancellations(limit: number): Promise<void> {
    const pendingOrders = await this.repo.listCancelPending(limit);
    for (const order of pendingOrders) {
      try {
        const releaseResult = await this.catalog.release(order.id);
        if (releaseResult.kind === 'released') {
          await this.repo.markCancelled(order.id, this.clock.now().toISOString());
        } else {
          this.logger({
            service: 'order',
            event: 'reconcile_cancellation_pending',
            orderId: order.id,
            reason: releaseResult.reason,
          });
        }
      } catch (error) {
        this.logger({
          service: 'order',
          event: 'reconcile_cancellation_error',
          orderId: order.id,
          errorType: error instanceof Error ? error.name : 'unknown',
        });
      }
    }
  }

  private async completeRelease(order: OrderRecord, buyerId: string): Promise<LifecycleResult> {
    const releaseResult = await this.catalog.release(order.id);
    if (releaseResult.kind === 'released') {
      const updated = await this.repo.markCancelled(order.id, this.clock.now().toISOString());
      if (updated) {
        return { statusCode: 200, order: updated };
      }
      const latest = await this.repo.findByIdForBuyer(order.id, buyerId);
      if (latest && latest.status === 'CANCELLED') {
        return { statusCode: 200, order: latest };
      }
      return {
        statusCode: 202,
        order: latest ?? order,
        location: `/api/v1/orders/${order.id}`,
      };
    }

    this.logger({
      service: 'order',
      event: 'cancel_release_pending',
      orderId: order.id,
      reason: releaseResult.reason,
    });

    return {
      statusCode: 202,
      order,
      location: `/api/v1/orders/${order.id}`,
    };
  }
}
