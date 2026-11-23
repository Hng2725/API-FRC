import { timingSafeEqual } from 'node:crypto';
import { ApiError, createServiceApp, finishApp, requireAuth, type Logger, type TokenService } from '@frc/common';
import type { RequestHandler } from 'express';

export interface CatalogDependencies { tokens: TokenService; internalToken: string; healthCheck: () => Promise<void>; logger?: Logger }
export function createCatalogApp(deps: CatalogDependencies) {
  const app = createServiceApp({ serviceName: 'catalog', healthCheck: deps.healthCheck, ...(deps.logger ? { logger: deps.logger } : {}) });
  const pending: RequestHandler = () => { throw new ApiError(501, 'NOT_IMPLEMENTED', 'Catalog business APIs belong to Lâm and are not implemented in G1.'); };
  app.get('/api/v1/offers', pending);
  app.get('/api/v1/offers/:id', pending);
  app.post('/api/v1/offers', requireAuth(deps.tokens, 'MERCHANT'), pending);
  app.patch('/api/v1/offers/:id', requireAuth(deps.tokens, 'MERCHANT'), pending);
  app.put('/api/v1/offers/:id/publication', requireAuth(deps.tokens, 'MERCHANT'), pending);
  const internalAuth: RequestHandler = (req, _res, next) => {
    const supplied = Buffer.from(req.get('X-Service-Token') ?? '');
    const expected = Buffer.from(deps.internalToken);
    if (!expected.length || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new ApiError(401, 'UNAUTHORIZED', 'A valid service token is required.');
    next();
  };
  app.put('/internal/reservations/:orderId', internalAuth, pending);
  app.put('/internal/reservations/:orderId/release', internalAuth, pending);
  return finishApp(app, deps.logger);
}
