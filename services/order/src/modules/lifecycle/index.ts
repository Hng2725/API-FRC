import type { Router } from 'express';
import type { LifecycleDeps } from '../../contracts.js';
import { createLifecycleRouterFromService } from './controller.js';
import { PgLifecycleRepository } from './repository.js';
import { LifecycleService } from './service.js';

export function createLifecycleRouter(deps: LifecycleDeps): Router {
  const repo = new PgLifecycleRepository(deps.db);
  const service = new LifecycleService(repo, deps.catalog, deps.clock);
  return createLifecycleRouterFromService(service);
}

export async function reconcileCancellations(deps: LifecycleDeps, limit: number): Promise<void> {
  const repo = new PgLifecycleRepository(deps.db);
  const service = new LifecycleService(repo, deps.catalog, deps.clock);
  await service.reconcileCancellations(limit);
}

export { createLifecycleRouterFromService } from './controller.js';
export { PgLifecycleRepository } from './repository.js';
export { LifecycleService, type LifecycleResult } from './service.js';
export type { LifecycleRepository, OrderFailure, OrderRecord } from './types.js';
