export type OfferStatus = 'DRAFT' | 'PUBLISHED';

export interface OfferRecord {
  id: string;
  merchantId: string;
  title: string;
  description: string;
  originalPrice: number;
  price: number;
  totalQuantity: number;
  remainingQuantity: number;
  saleStartAt: string;
  pickupStartAt: string;
  pickupEndAt: string;
  status: OfferStatus;
  createdAt: string;
  updatedAt: string;
}

export interface NewOffer {
  id: string;
  merchantId: string;
  title: string;
  description: string;
  originalPrice: number;
  price: number;
  totalQuantity: number;
  saleStartAt: string;
  pickupStartAt: string;
  pickupEndAt: string;
}

export interface OfferPatch {
  title?: string;
  description?: string;
  originalPrice?: number;
  price?: number;
  totalQuantity?: number;
  saleStartAt?: string;
  pickupStartAt?: string;
  pickupEndAt?: string;
}

export interface OfferPage {
  items: OfferRecord[];
  total: number;
}

export interface OfferRepository {
  listPublished(page: number, pageSize: number): Promise<OfferPage>;
  findPublishedById(id: string): Promise<OfferRecord | null>;
  createDraft(input: NewOffer): Promise<OfferRecord>;
  updateDraft(id: string, merchantId: string, patch: OfferPatch, validateMerged: (current: OfferRecord) => void): Promise<OfferRecord>;
  publish(id: string, merchantId: string, validateDraft: (current: OfferRecord) => void): Promise<OfferRecord>;
}
