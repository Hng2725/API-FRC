import { Router, type Request } from 'express';
import { ApiError, requireAuth, sendSuccess, type TokenService } from '@frc/common';
import { parseCreateOfferInput, parseEmptyObjectBody, parseOfferPatch, parsePaginationQuery, parseUuid } from './dto.js';
import type { OffersService } from './service.js';

function merchantActorId(req: Request): string {
  if (!req.actor) throw new ApiError(401, 'UNAUTHORIZED', 'Authentication required.');
  return req.actor.userId;
}

export function createOffersRouter(service: OffersService, tokens: TokenService): Router {
  const router = Router();
  const requireMerchant = requireAuth(tokens, 'MERCHANT');

  router.get('/', async (req, res) => {
    const { page, pageSize } = parsePaginationQuery(req.query as Record<string, unknown>);
    const result = await service.listPublished(page, pageSize);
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
    const id = parseUuid(req.params.id, 'id');
    sendSuccess(res, await service.getPublished(id));
  });

  router.post('/', requireMerchant, async (req, res) => {
    const input = parseCreateOfferInput(req.body);
    sendSuccess(res, await service.createDraft(merchantActorId(req), input), 201);
  });

  router.patch('/:id', requireMerchant, async (req, res) => {
    const id = parseUuid(req.params.id, 'id');
    const patch = parseOfferPatch(req.body);
    sendSuccess(res, await service.updateDraft(id, merchantActorId(req), patch));
  });

  router.put('/:id/publication', requireMerchant, async (req, res) => {
    const id = parseUuid(req.params.id, 'id');
    parseEmptyObjectBody(req.body);
    sendSuccess(res, await service.publish(id, merchantActorId(req)));
  });

  return router;
}
