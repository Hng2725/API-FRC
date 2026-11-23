import { Router, type Request } from 'express';
import { z } from 'zod';
import { ApiError, sendSuccess } from '@frc/common';
import { displayNameSchema } from '../auth/dto.js';
import type { UsersService } from './service.js';

const patchSchema = z.object({ displayName: displayNameSchema }).strict();
function actorId(req: Request): string { if (!req.actor) throw new ApiError(401, 'UNAUTHORIZED', 'Authentication required.'); return req.actor.userId; }
export function createUsersRouter(service: UsersService): Router {
  const router = Router();
  router.get('/me', async (req, res) => sendSuccess(res, await service.findMe(actorId(req))));
  router.patch('/me', async (req, res) => sendSuccess(res, await service.updateMe(actorId(req), patchSchema.parse(req.body).displayName)));
  return router;
}
