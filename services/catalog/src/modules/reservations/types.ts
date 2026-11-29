export type ReservationState = 'ALLOCATED' | 'RELEASED' | 'REJECTED';

export interface AllocationInput {
  orderId: string;
  offerId: string;
  buyerId: string;
  quantity: number;
}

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

export interface ReservationRecord {
  orderId: string;
  offerId: string | null;
  requestedOfferId: string;
  buyerId: string;
  quantity: number;
  requestFingerprint: string;
  state: ReservationState;
  snapshot: AllocationSnapshot | null;
  rejection: BusinessRejection | null;
  createdAt: string;
  updatedAt: string;
}

export type AllocateOutcome =
  | { kind: 'allocated'; snapshot: AllocationSnapshot }
  | { kind: 'rejected'; error: BusinessRejection };

export interface ReleaseResult {
  orderId: string;
  state: 'RELEASED';
}

export interface ReservationRepository {
  allocate(input: AllocationInput, fingerprint: string, now: Date): Promise<AllocateOutcome>;
  release(orderId: string): Promise<ReleaseResult>;
}
