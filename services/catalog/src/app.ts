import { timingSafeEqual } from 'node:crypto';
import { ApiError, createServiceApp, finishApp, systemClock, type Clock, type Logger, type TokenService } from '@frc/common';
import type { RequestHandler } from 'express';
import { createOffersRouter } from './modules/offers/controller.js';
import { OffersService } from './modules/offers/service.js';
import type { OfferRepository } from './modules/offers/types.js';
import { createReservationsRouter } from './modules/reservations/controller.js';
import { ReservationsService } from './modules/reservations/service.js';
import type { ReservationRepository } from './modules/reservations/types.js';

export interface CatalogDependencies {
  offers: OfferRepository;
  reservations: ReservationRepository;
  tokens: TokenService;
  internalToken: string;
  healthCheck: () => Promise<void>;
  clock?: Clock;
  afterReserveDelayMs?: number;
  logger?: Logger;
}

export function createCatalogApp(deps: CatalogDependencies) {
  const clock = deps.clock ?? systemClock;
  const app = createServiceApp({
    serviceName: 'catalog',
    healthCheck: deps.healthCheck,
    ...(deps.logger ? { logger: deps.logger } : {}),
  });

  const offersService = new OffersService(deps.offers, clock);
  app.use('/api/v1/offers', createOffersRouter(offersService, deps.tokens));

  const internalAuth: RequestHandler = (req, _res, next) => {
    const supplied = Buffer.from(req.get('X-Service-Token') ?? '');
    const expected = Buffer.from(deps.internalToken);
    if (!expected.length || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ApiError(401, 'UNAUTHORIZED', 'A valid service token is required.');
    }
    next();
  };

  const reservationsService = new ReservationsService(deps.reservations, clock, deps.afterReserveDelayMs ?? 0);
  app.use('/internal/reservations', internalAuth, createReservationsRouter(reservationsService));

  return finishApp(app, deps.logger);
}
