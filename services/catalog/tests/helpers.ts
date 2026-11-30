import { ApiError } from '@frc/common';
import type { NewOffer, OfferPage, OfferPatch, OfferRecord, OfferRepository } from '../src/modules/offers/types.js';
import type {
  AllocateOutcome,
  AllocationInput,
  AllocationSnapshot,
  BusinessRejection,
  ReleaseResult,
  ReservationRecord,
  ReservationRepository,
} from '../src/modules/reservations/types.js';

// Test doubles only. Production always constructs PostgreSQL repositories.
export class MemoryOffers implements OfferRepository {
  readonly records = new Map<string, OfferRecord>();
  private seq = 0;

  async listPublished(page: number, pageSize: number): Promise<OfferPage> {
    const published = [...this.records.values()]
      .filter(offer => offer.status === 'PUBLISHED')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const offset = (page - 1) * pageSize;
    return { items: published.slice(offset, offset + pageSize), total: published.length };
  }

  async findPublishedById(id: string): Promise<OfferRecord | null> {
    const offer = this.records.get(id);
    return offer && offer.status === 'PUBLISHED' ? { ...offer } : null;
  }

  async createDraft(input: NewOffer): Promise<OfferRecord> {
    const now = new Date(Date.now() + this.seq++).toISOString();
    const record: OfferRecord = {
      ...input,
      remainingQuantity: input.totalQuantity,
      status: 'DRAFT',
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(record.id, record);
    return { ...record };
  }

  async updateDraft(id: string, merchantId: string, patch: OfferPatch, validateMerged: (merged: OfferRecord) => void): Promise<OfferRecord> {
    const current = this.records.get(id);
    if (!current || current.merchantId !== merchantId) {
      throw new ApiError(404, 'OFFER_NOT_FOUND', 'Offer not found.');
    }
    if (current.status !== 'DRAFT') {
      throw new ApiError(409, 'OFFER_IMMUTABLE', 'Published offers cannot be modified.');
    }
    const nextQuantity = patch.totalQuantity ?? current.totalQuantity;
    const merged: OfferRecord = {
      ...current,
      title: patch.title ?? current.title,
      description: patch.description ?? current.description,
      originalPrice: patch.originalPrice ?? current.originalPrice,
      price: patch.price ?? current.price,
      totalQuantity: nextQuantity,
      remainingQuantity: nextQuantity,
      saleStartAt: patch.saleStartAt ?? current.saleStartAt,
      pickupStartAt: patch.pickupStartAt ?? current.pickupStartAt,
      pickupEndAt: patch.pickupEndAt ?? current.pickupEndAt,
      updatedAt: new Date(Date.now() + this.seq++).toISOString(),
    };
    validateMerged(merged);
    this.records.set(id, merged);
    return { ...merged };
  }

  async publish(id: string, merchantId: string, validateDraft: (current: OfferRecord) => void): Promise<OfferRecord> {
    const current = this.records.get(id);
    if (!current || current.merchantId !== merchantId) {
      throw new ApiError(404, 'OFFER_NOT_FOUND', 'Offer not found.');
    }
    if (current.status === 'PUBLISHED') {
      return { ...current };
    }
    validateDraft(current);
    const published: OfferRecord = {
      ...current,
      status: 'PUBLISHED',
      updatedAt: new Date(Date.now() + this.seq++).toISOString(),
    };
    this.records.set(id, published);
    return { ...published };
  }
}

export class MemoryReservations implements ReservationRepository {
  readonly records = new Map<string, ReservationRecord>();

  constructor(private readonly offers: MemoryOffers) {}

  async allocate(input: AllocationInput, fingerprint: string, now: Date): Promise<AllocateOutcome> {
    const existing = this.records.get(input.orderId);
    if (existing) {
      if (existing.requestFingerprint !== fingerprint) {
        throw new ApiError(409, 'RESERVATION_PAYLOAD_MISMATCH', 'Order ID was already used with a different reservation payload.');
      }
      if (existing.state === 'ALLOCATED' && existing.snapshot) {
        return { kind: 'allocated', snapshot: { ...existing.snapshot } };
      }
      if (existing.state === 'RELEASED') {
        throw new ApiError(409, 'RESERVATION_RELEASED', 'Reservation has already been released.');
      }
      if (existing.rejection) {
        return { kind: 'rejected', error: { ...existing.rejection } };
      }
      throw new Error('Invalid reservation state.');
    }

    const offer = this.offers.records.get(input.offerId);
    const nowIso = now.toISOString();
    const recordRejection = (error: BusinessRejection): AllocateOutcome => {
      this.records.set(input.orderId, {
        orderId: input.orderId,
        offerId: offer ? offer.id : null,
        requestedOfferId: input.offerId,
        buyerId: input.buyerId,
        quantity: input.quantity,
        requestFingerprint: fingerprint,
        state: 'REJECTED',
        snapshot: null,
        rejection: error,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      return { kind: 'rejected', error };
    };

    if (!offer) {
      return recordRejection({ httpStatus: 404, code: 'OFFER_NOT_FOUND', message: 'Offer not found.' });
    }
    const nowMs = now.getTime();
    if (offer.status !== 'PUBLISHED' || nowMs < Date.parse(offer.saleStartAt) || nowMs >= Date.parse(offer.pickupStartAt)) {
      return recordRejection({ httpStatus: 409, code: 'OFFER_NOT_AVAILABLE', message: 'Offer is not available for reservation.' });
    }
    if (offer.remainingQuantity < input.quantity) {
      return recordRejection({ httpStatus: 409, code: 'OUT_OF_STOCK', message: 'Insufficient remaining quantity.' });
    }

    const totalPrice = offer.price * input.quantity;
    if (!Number.isSafeInteger(totalPrice)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Calculated total price exceeds safe integer bounds.');
    }
    offer.remainingQuantity -= input.quantity;
    offer.updatedAt = nowIso;

    const snapshot: AllocationSnapshot = {
      orderId: input.orderId,
      offerId: offer.id,
      buyerId: input.buyerId,
      merchantId: offer.merchantId,
      quantity: input.quantity,
      unitPrice: offer.price,
      totalPrice,
      pickupStartAt: offer.pickupStartAt,
      pickupEndAt: offer.pickupEndAt,
    };

    this.records.set(input.orderId, {
      orderId: input.orderId,
      offerId: offer.id,
      requestedOfferId: input.offerId,
      buyerId: input.buyerId,
      quantity: input.quantity,
      requestFingerprint: fingerprint,
      state: 'ALLOCATED',
      snapshot,
      rejection: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    return { kind: 'allocated', snapshot };
  }

  async release(orderId: string): Promise<ReleaseResult> {
    const existing = this.records.get(orderId);
    if (!existing) {
      throw new ApiError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found.');
    }
    if (existing.state === 'RELEASED') {
      return { orderId, state: 'RELEASED' };
    }
    if (existing.state === 'REJECTED') {
      throw new ApiError(409, 'RESERVATION_NOT_ALLOCATED', 'Rejected reservation cannot be released.');
    }
    const offer = existing.offerId ? this.offers.records.get(existing.offerId) : undefined;
    if (offer) {
      offer.remainingQuantity += existing.quantity;
    }
    existing.state = 'RELEASED';
    existing.updatedAt = new Date().toISOString();
    return { orderId, state: 'RELEASED' };
  }
}
