import { Router } from 'express';
import { sendSuccess } from '@frc/common';
import { parseEmptyObjectBody, parseUuid } from '../offers/dto.js';
import { parseAllocationBody } from './dto.js';
import type { ReservationsService } from './service.js';

export function createReservationsRouter(service: ReservationsService): Router {
  const router = Router();

  router.put('/:orderId', async (req, res) => {
    const input = parseAllocationBody(req.params.orderId, req.body);
    sendSuccess(res, await service.allocate(input));
  });

  router.put('/:orderId/release', async (req, res) => {
    const orderId = parseUuid(req.params.orderId, 'orderId');
    parseEmptyObjectBody(req.body);
    sendSuccess(res, await service.release(orderId));
  });

  return router;
}
