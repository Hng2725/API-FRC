import type { Router } from 'express';
import type { Pool } from 'pg';
import type { Clock } from '@frc/common';

// Frozen G1 interface; Hiếu owns this file after handoff. No database model is shared across services.
export type OrderStatus = 'PENDING' | 'CONFIRMED' | 'FAILED' | 'CANCEL_PENDING' | 'CANCELLED' | 'PICKED_UP';
export interface AllocationInput { orderId: string; offerId: string; buyerId: string; quantity: number }
export interface AllocationSnapshot extends AllocationInput {
  merchantId: string;
  unitPrice: number;
  totalPrice: number;
  pickupStartAt: string;
  pickupEndAt: string;
}
export interface BusinessRejection {
  httpStatus: 404 | 409;
  code: 'OFFER_NOT_FOUND' | 'OFFER_NOT_AVAILABLE' | 'OUT_OF_STOCK';
  message: string;
}
export type AllocateResult =
  | { kind: 'allocated'; snapshot: AllocationSnapshot }
  | { kind: 'rejected'; error: BusinessRejection }
  | { kind: 'unknown'; reason: string };
export type ReleaseResult = { kind: 'released' } | { kind: 'unknown'; reason: string };
export interface CatalogCallContext { requestId?: string }
export interface CatalogClient {
  allocate(input: AllocationInput, context?: CatalogCallContext): Promise<AllocateResult>;
  release(orderId: string, context?: CatalogCallContext): Promise<ReleaseResult>;
}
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
export interface LifecycleDeps { db: Pool; catalog: CatalogClient; clock: Clock }
export type CreateLifecycleRouter = (deps: LifecycleDeps) => Router;
export type ReconcileCancellations = (deps: LifecycleDeps, limit: number) => Promise<void>;
