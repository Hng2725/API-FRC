import { ApiError, createServiceApp, finishApp, requireAuth, type Logger, type TokenService } from '@frc/common';
import type { RequestHandler } from 'express';

export interface OrderDependencies { tokens: TokenService; healthCheck: () => Promise<void>; logger?: Logger }
export function createOrderApp(deps: OrderDependencies) {
  const app = createServiceApp({ serviceName: 'order', healthCheck: deps.healthCheck, ...(deps.logger ? { logger: deps.logger } : {}) });
  const pending: RequestHandler = () => { throw new ApiError(501, 'NOT_IMPLEMENTED', 'Order business APIs belong to Hiếu/Dương and are not implemented in G1.'); };
  app.use('/api/v1/orders', requireAuth(deps.tokens, 'BUYER'));
  app.post('/api/v1/orders', pending);
  app.get('/api/v1/orders', pending);
  app.get('/api/v1/orders/:id', pending);
  app.put('/api/v1/orders/:id/cancellation', pending);
  app.put('/api/v1/orders/:id/pickup', pending);
  return finishApp(app, deps.logger);
}
