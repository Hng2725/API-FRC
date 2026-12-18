import { Router, type Request } from 'express';
import { ApiError, sendSuccess } from '@frc/common';
import { parsePaginationQuery, parseUuid } from './dto.js';
import type { OrderQueriesService } from './service.js';

function requireBuyerId(req: Request): string {
  if (!req.actor) throw new ApiError(401, 'UNAUTHORIZED', 'A valid Bearer token is required.');
  return req.actor.userId;
}

export function createOrderQueriesRouter(service: OrderQueriesService): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const buyerId = requireBuyerId(req);
    const { page, pageSize } = parsePaginationQuery(req.query as Record<string, unknown>);
    const result = await service.listOwnOrders(buyerId, page, pageSize);
    res.status(200).json({
      data: result.items,
      meta: {
        requestId: res.locals.requestId,
        page,
        pageSize,
        total: result.total,
      },
    });
  });

  router.get('/:id', async (req, res) => {
    const buyerId = requireBuyerId(req);
    const orderId = parseUuid(req.params.id, 'id');
    sendSuccess(res, await service.getOwnOrder(orderId, buyerId));
  });

  return router;
}
