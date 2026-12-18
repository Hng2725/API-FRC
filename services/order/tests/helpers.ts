import { randomUUID } from 'node:crypto';
import { createTokenService, type Clock, type Role } from '@frc/common';
import type {
  AllocateResult,
  AllocationInput,
  AllocationSnapshot,
  BusinessRejection,
  CatalogClient,
  OrderRecord,
  ReleaseResult,
} from '../src/contracts.js';
import { createOrderApp, type OrderLifecycleMount } from '../src/app.js';
import type {
  InsertPendingOrderInput,
  OrderPlacementRepository,
  StoredPlacementOrder,
} from '../src/modules/placement/repository.js';
import type { OrderQueriesRepository } from '../src/modules/queries/repository.js';

export const TEST_JWT_SECRET = 'order-unit-test-secret-at-least-32-bytes';

export function createTestTokens() {
  return createTokenService(TEST_JWT_SECRET);
}

export async function signBuyerToken(userId: string = randomUUID(), roles: Role[] = ['BUYER']): Promise<string> {
  return createTestTokens().sign({ userId, roles });
}

export function createFakeClock(initialIso = '2026-11-29T10:30:00.000Z'): { clock: Clock; advanceMs(ms: number): void; set(iso: string): void } {
  let currentMs = Date.parse(initialIso);
  return {
    clock: { now: () => new Date(currentMs) },
    advanceMs(ms: number) { currentMs += ms; },
    set(iso: string) { currentMs = Date.parse(iso); },
  };
}

export function buildSnapshot(input: AllocationInput, overrides: Partial<AllocationSnapshot> = {}): AllocationSnapshot {
  const unitPrice = overrides.unitPrice ?? 25000;
  return {
    orderId: input.orderId.toLowerCase(),
    offerId: input.offerId.toLowerCase(),
    buyerId: input.buyerId.toLowerCase(),
    merchantId: overrides.merchantId ?? '33333333-3333-4333-8333-333333333333',
    quantity: input.quantity,
    unitPrice,
    totalPrice: overrides.totalPrice ?? unitPrice * input.quantity,
    pickupStartAt: overrides.pickupStartAt ?? '2026-11-29T12:00:00.000Z',
    pickupEndAt: overrides.pickupEndAt ?? '2026-11-29T14:00:00.000Z',
  };
}

interface StoredRow {
  order: OrderRecord;
  idempotencyKey: string;
  requestHash: string;
}

export class InMemoryOrderStore implements OrderQueriesRepository, OrderPlacementRepository {
  readonly rows = new Map<string, StoredRow>();
  private readonly keyIndex = new Map<string, string>();
  failNextConfirmWith: Error | null = null;
  failNextFailWith: Error | null = null;

  seed(order: OrderRecord, idempotencyKey = `seed-${order.id}`, requestHash = `hash-${order.id}`): void {
    const cloned = structuredClone(order);
    this.rows.set(order.id, { order: cloned, idempotencyKey, requestHash });
    this.keyIndex.set(`${order.buyerId}:${idempotencyKey}`, order.id);
  }

  async insertPendingOrFindExisting(
    input: InsertPendingOrderInput,
  ): Promise<{ created: boolean; record: StoredPlacementOrder }> {
    const composite = `${input.buyerId}:${input.idempotencyKey}`;
    const existingId = this.keyIndex.get(composite);
    if (existingId) {
      const existing = this.rows.get(existingId)!;
      return {
        created: false,
        record: { order: structuredClone(existing.order), requestHash: existing.requestHash },
      };
    }

    const iso = input.now.toISOString();
    const order: OrderRecord = {
      id: input.id,
      buyerId: input.buyerId,
      offerId: input.offerId,
      quantity: input.quantity,
      status: 'PENDING',
      snapshot: null,
      failure: null,
      cancellationAcceptedAt: null,
      createdAt: iso,
      updatedAt: iso,
    };
    this.rows.set(order.id, { order: structuredClone(order), idempotencyKey: input.idempotencyKey, requestHash: input.requestHash });
    this.keyIndex.set(composite, order.id);
    return { created: true, record: { order, requestHash: input.requestHash } };
  }

  async confirmPendingOrder(orderId: string, snapshot: AllocationSnapshot, now: Date): Promise<OrderRecord | null> {
    if (this.failNextConfirmWith) {
      const err = this.failNextConfirmWith;
      this.failNextConfirmWith = null;
      throw err;
    }
    const stored = this.rows.get(orderId);
    if (!stored || stored.order.status !== 'PENDING') return null;
    stored.order = {
      ...stored.order,
      status: 'CONFIRMED',
      snapshot: structuredClone(snapshot),
      failure: null,
      updatedAt: now.toISOString(),
    };
    return structuredClone(stored.order);
  }

  async failPendingOrder(orderId: string, failure: BusinessRejection, now: Date): Promise<OrderRecord | null> {
    if (this.failNextFailWith) {
      const err = this.failNextFailWith;
      this.failNextFailWith = null;
      throw err;
    }
    const stored = this.rows.get(orderId);
    if (!stored || stored.order.status !== 'PENDING') return null;
    stored.order = {
      ...stored.order,
      status: 'FAILED',
      snapshot: null,
      failure: { ...failure },
      updatedAt: now.toISOString(),
    };
    return structuredClone(stored.order);
  }

  async findById(orderId: string): Promise<OrderRecord | null> {
    const stored = this.rows.get(orderId);
    return stored ? structuredClone(stored.order) : null;
  }

  async listPending(limit: number): Promise<OrderRecord[]> {
    return [...this.rows.values()]
      .map(entry => entry.order)
      .filter(order => order.status === 'PENDING')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .slice(0, limit)
      .map(order => structuredClone(order));
  }

  async listByBuyer(buyerId: string, page: number, pageSize: number): Promise<{ items: OrderRecord[]; total: number }> {
    const matching = [...this.rows.values()]
      .map(entry => entry.order)
      .filter(order => order.buyerId === buyerId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const offset = (page - 1) * pageSize;
    return {
      items: matching.slice(offset, offset + pageSize).map(order => structuredClone(order)),
      total: matching.length,
    };
  }

  async findByIdForBuyer(orderId: string, buyerId: string): Promise<OrderRecord | null> {
    const stored = this.rows.get(orderId);
    if (!stored || stored.order.buyerId !== buyerId) return null;
    return structuredClone(stored.order);
  }
}

export class FakeCatalogClient implements CatalogClient {
  readonly allocateCalls: AllocationInput[] = [];
  readonly releaseCalls: string[] = [];
  onAllocate: (input: AllocationInput) => Promise<AllocateResult> | AllocateResult = input => ({
    kind: 'allocated',
    snapshot: buildSnapshot(input),
  });
  onRelease: (orderId: string) => Promise<ReleaseResult> | ReleaseResult = () => ({ kind: 'released' });

  async allocate(input: AllocationInput): Promise<AllocateResult> {
    this.allocateCalls.push(structuredClone(input));
    return this.onAllocate(input);
  }

  async release(orderId: string): Promise<ReleaseResult> {
    this.releaseCalls.push(orderId);
    return this.onRelease(orderId);
  }
}

export function createTestOrderApp(options: {
  store?: InMemoryOrderStore;
  catalog?: CatalogClient;
  clock?: Clock;
  lifecycle?: OrderLifecycleMount;
} = {}) {
  const store = options.store ?? new InMemoryOrderStore();
  const catalog = options.catalog ?? new FakeCatalogClient();
  const clock = options.clock ?? createFakeClock().clock;
  const app = createOrderApp({
    tokens: createTestTokens(),
    queries: store,
    placement: store,
    catalog,
    clock,
    healthCheck: async () => {},
    logger: () => {},
    ...(options.lifecycle ? { lifecycle: options.lifecycle } : {}),
  });
  return { app, store, catalog, clock };
}
