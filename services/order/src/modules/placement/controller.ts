import { Router, type Request } from 'express';
import { ApiError, sendSuccess } from '@frc/common';
import { parseCreateOrderBody, parseIdempotencyKey } from './dto.js';
import type { OrderPlacementService } from './service.js';

function requireBuyerId(req: Request): string {
  if (!req.actor) throw new ApiError(401, 'UNAUTHORIZED', 'A valid Bearer token is required.');
  return req.actor.userId;
}

export function createOrderPlacementRouter(service: OrderPlacementService): Router {
  const router = Router();

  router.post('/', async (req, res) => {
    const buyerId = requireBuyerId(req);
    const idempotencyKey = parseIdempotencyKey(req.get('Idempotency-Key'));
    const input = parseCreateOrderBody(req.body);
    const result = await service.placeOrder(buyerId, idempotencyKey, input, String(res.locals.requestId));
    if (result.status === 202) {
      res.setHeader('Location', result.location);
    }
    sendSuccess(res, result.order, result.status);
  });

  return router;
}
