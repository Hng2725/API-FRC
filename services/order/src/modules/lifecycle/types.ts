import type { AllocationSnapshot, OrderStatus } from '../../contracts.js';

export interface OrderFailure {
  httpStatus: number;
  code: string;
  message: string;
}

export interface OrderRecord {
  id: string;
  buyerId: string;
  offerId: string;
  quantity: number;
  status: OrderStatus;
  snapshot: AllocationSnapshot | null;
  failure: OrderFailure | null;
  cancellationAcceptedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LifecycleRepository {
  findByIdForBuyer(orderId: string, buyerId: string): Promise<OrderRecord | null>;
  markCancelPending(orderId: string, buyerId: string, acceptedAtIso: string): Promise<OrderRecord | null>;
  markCancelled(orderId: string, updatedAtIso: string): Promise<OrderRecord | null>;
  markPickedUp(orderId: string, buyerId: string, updatedAtIso: string): Promise<OrderRecord | null>;
  listCancelPending(limit: number): Promise<OrderRecord[]>;
}
