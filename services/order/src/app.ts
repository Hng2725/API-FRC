import {
  ApiError,
  createServiceApp,
  finishApp,
  requireAuth,
  systemClock,
  type Clock,
  type Logger,
  type TokenService,
} from '@frc/common';
import type { RequestHandler } from 'express';
import type { CatalogClient, CreateLifecycleRouter, LifecycleDeps } from './contracts.js';
import { createOrderPlacementRouter } from './modules/placement/controller.js';
import type { OrderPlacementRepository } from './modules/placement/repository.js';
import { OrderPlacementService } from './modules/placement/service.js';
import { createOrderQueriesRouter } from './modules/queries/controller.js';
import type { OrderQueriesRepository } from './modules/queries/repository.js';
import { OrderQueriesService } from './modules/queries/service.js';

export interface OrderLifecycleMount {
  deps: LifecycleDeps;
  createRouter: CreateLifecycleRouter;
}

export interface OrderDependencies {
  tokens: TokenService;
  queries: OrderQueriesRepository;
  placement: OrderPlacementRepository;
  catalog: CatalogClient;
  clock?: Clock;
  healthCheck: () => Promise<void>;
  logger?: Logger;
  lifecycle?: OrderLifecycleMount;
}

export function createOrderApp(deps: OrderDependencies) {
  const clock = deps.clock ?? systemClock;
  const app = createServiceApp({
    serviceName: 'order',
    healthCheck: deps.healthCheck,
    ...(deps.logger ? { logger: deps.logger } : {}),
  });

  app.use('/api/v1/orders', requireAuth(deps.tokens, 'BUYER'));

  const placementService = new OrderPlacementService(deps.placement, deps.catalog, clock, deps.logger);
  const queriesService = new OrderQueriesService(deps.queries);

  app.use('/api/v1/orders', createOrderPlacementRouter(placementService));
  app.use('/api/v1/orders', createOrderQueriesRouter(queriesService));

  if (deps.lifecycle) {
    app.use('/api/v1/orders', deps.lifecycle.createRouter(deps.lifecycle.deps));
  } else {
    const pendingLifecycle: RequestHandler = () => {
      throw new ApiError(501, 'NOT_IMPLEMENTED', 'Order lifecycle APIs belong to Dương and are not mounted yet.');
    };
    app.put('/api/v1/orders/:id/cancellation', pendingLifecycle);
    app.put('/api/v1/orders/:id/pickup', pendingLifecycle);
  }

  return finishApp(app, deps.logger);
}
