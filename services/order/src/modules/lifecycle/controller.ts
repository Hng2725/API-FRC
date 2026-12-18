import { Router, type Request } from 'express';
import { ApiError, sendSuccess } from '@frc/common';
import { parseEmptyObjectBody, parseUuid } from './dto.js';
import type { LifecycleService } from './service.js';

function buyerActorId(req: Request): string {
  if (!req.actor) {
    throw new ApiError(401, 'UNAUTHORIZED', 'A valid Bearer token is required.');
  }
  if (!req.actor.roles.includes('BUYER')) {
    throw new ApiError(403, 'FORBIDDEN', 'The required role is missing.');
  }
  return req.actor.userId;
}

export function createLifecycleRouterFromService(service: LifecycleService): Router {
  const router = Router();

  router.put('/:id/cancellation', async (req, res) => {
    const orderId = parseUuid(req.params.id, 'id');
    const buyerId = buyerActorId(req);
    parseEmptyObjectBody(req.body);
    const result = await service.cancelOrder(orderId, buyerId);
    if (result.statusCode === 202 && result.location) {
      res.setHeader('Location', result.location);
    }
    sendSuccess(res, result.order, result.statusCode);
  });

  router.put('/:id/pickup', async (req, res) => {
    const orderId = parseUuid(req.params.id, 'id');
    const buyerId = buyerActorId(req);
    parseEmptyObjectBody(req.body);
    const order = await service.pickupOrder(orderId, buyerId);
    sendSuccess(res, order, 200);
  });

  return router;
}
