import { randomUUID } from 'node:crypto';
import { ApiError, jsonLogger, type Clock, type Logger } from '@frc/common';
import type { CatalogClient, OrderRecord } from '../../contracts.js';
import { computeOrderRequestHash, type CreateOrderInput } from './dto.js';
import type { OrderPlacementRepository } from './repository.js';

export type PlaceOrderOutcome =
  | { status: 201; order: OrderRecord }
  | { status: 200; order: OrderRecord }
  | { status: 202; order: OrderRecord; location: string };

function orderLocation(orderId: string): string {
  return `/api/v1/orders/${orderId}`;
}

function outcomeForStoredOrder(order: OrderRecord): PlaceOrderOutcome {
  if (order.status === 'CONFIRMED' || order.status === 'PICKED_UP' || order.status === 'CANCELLED') {
    return { status: 200, order };
  }
  if (order.status === 'PENDING' || order.status === 'CANCEL_PENDING') {
    return { status: 202, order, location: orderLocation(order.id) };
  }
  if (order.failure) {
    throw new ApiError(order.failure.httpStatus, order.failure.code, order.failure.message);
  }
  throw new ApiError(500, 'INTERNAL_ERROR', 'Failed order is missing failure details.');
}

export class OrderPlacementService {
  private readonly logger: Logger;

  constructor(
    private readonly repository: OrderPlacementRepository,
    private readonly catalog: CatalogClient,
    private readonly clock: Clock,
    logger: Logger = jsonLogger,
  ) {
    this.logger = logger;
  }

  async placeOrder(
    buyerId: string,
    idempotencyKey: string,
    input: CreateOrderInput,
    requestId: string,
  ): Promise<PlaceOrderOutcome> {
    const normalizedBuyerId = buyerId.toLowerCase();
    const requestHash = computeOrderRequestHash(input);

    const { created, record } = await this.repository.insertPendingOrFindExisting({
      id: randomUUID(),
      buyerId: normalizedBuyerId,
      offerId: input.offerId,
      quantity: input.quantity,
      idempotencyKey,
      requestHash,
      now: this.clock.now(),
    });

    if (!created) {
      if (record.requestHash !== requestHash) {
        throw new ApiError(
          409,
          'IDEMPOTENCY_KEY_REUSED',
          'Idempotency-Key was already used with a different request payload.',
        );
      }
      return outcomeForStoredOrder(record.order);
    }

    const pendingOrder = record.order;
    const allocation = await this.catalog.allocate(
      {
        orderId: pendingOrder.id,
        offerId: pendingOrder.offerId,
        buyerId: pendingOrder.buyerId,
        quantity: pendingOrder.quantity,
      },
      { requestId },
    );

    if (allocation.kind === 'allocated') {
      let confirmed: OrderRecord | null;
      try {
        confirmed = await this.repository.confirmPendingOrder(pendingOrder.id, allocation.snapshot, this.clock.now());
      } catch (error) {
        // Never compensate/release on DB persistence failure; durable PENDING allows worker reconciliation.
        this.logger({
          service: 'order',
          event: 'order_confirm_persist_failed',
          requestId,
          orderId: pendingOrder.id,
          errorType: error instanceof Error ? error.name : 'unknown',
        });
        return { status: 202, order: pendingOrder, location: orderLocation(pendingOrder.id) };
      }

      if (confirmed) {
        return { status: 201, order: confirmed };
      }

      const current = await this.repository.findById(pendingOrder.id);
      if (current) {
        return outcomeForStoredOrder(current);
      }
      return { status: 202, order: pendingOrder, location: orderLocation(pendingOrder.id) };
    }

    if (allocation.kind === 'rejected') {
      let failed: OrderRecord | null;
      try {
        failed = await this.repository.failPendingOrder(pendingOrder.id, allocation.error, this.clock.now());
      } catch (error) {
        this.logger({
          service: 'order',
          event: 'order_failure_persist_failed',
          requestId,
          orderId: pendingOrder.id,
          errorType: error instanceof Error ? error.name : 'unknown',
        });
        return { status: 202, order: pendingOrder, location: orderLocation(pendingOrder.id) };
      }

      if (failed) {
        throw new ApiError(allocation.error.httpStatus, allocation.error.code, allocation.error.message);
      }

      const current = await this.repository.findById(pendingOrder.id);
      if (current) {
        return outcomeForStoredOrder(current);
      }
      throw new ApiError(allocation.error.httpStatus, allocation.error.code, allocation.error.message);
    }

    this.logger({
      service: 'order',
      event: 'order_placement_pending',
      requestId,
      orderId: pendingOrder.id,
      reason: allocation.reason,
    });
    return { status: 202, order: pendingOrder, location: orderLocation(pendingOrder.id) };
  }
}
