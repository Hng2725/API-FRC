import { randomUUID } from 'node:crypto';
import { ApiError, type Clock } from '@frc/common';
import { validateOfferWindow, validatePriceRule, type CreateOfferInput } from './dto.js';
import type { OfferPage, OfferPatch, OfferRecord, OfferRepository } from './types.js';

export class OffersService {
  constructor(
    private readonly offers: OfferRepository,
    private readonly clock: Clock,
  ) {}

  async listPublished(page: number, pageSize: number): Promise<OfferPage> {
    return this.offers.listPublished(page, pageSize);
  }

  async getPublished(id: string): Promise<OfferRecord> {
    const offer = await this.offers.findPublishedById(id);
    if (!offer) {
      throw new ApiError(404, 'OFFER_NOT_FOUND', 'Offer not found.');
    }
    return offer;
  }

  async createDraft(merchantId: string, input: CreateOfferInput): Promise<OfferRecord> {
    return this.offers.createDraft({
      id: randomUUID(),
      merchantId,
      ...input,
    });
  }

  async updateDraft(id: string, merchantId: string, patch: OfferPatch): Promise<OfferRecord> {
    return this.offers.updateDraft(id, merchantId, patch, merged => {
      validatePriceRule(merged.originalPrice, merged.price);
      validateOfferWindow(merged.saleStartAt, merged.pickupStartAt, merged.pickupEndAt);
    });
  }

  async publish(id: string, merchantId: string): Promise<OfferRecord> {
    return this.offers.publish(id, merchantId, current => {
      validatePriceRule(current.originalPrice, current.price);
      validateOfferWindow(current.saleStartAt, current.pickupStartAt, current.pickupEndAt);
      if (this.clock.now().getTime() >= Date.parse(current.pickupStartAt)) {
        throw new ApiError(409, 'OFFER_NOT_AVAILABLE', 'Offer cannot be published at or after pickupStartAt.');
      }
    });
  }
}
