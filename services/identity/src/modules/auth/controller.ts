import { Router } from 'express';
import { sendSuccess } from '@frc/common';
import { loginSchema, registerSchema } from './dto.js';
import type { AuthService } from './service.js';

export function createAuthRouter(service: AuthService): Router {
  const router = Router();
  router.post('/register', async (req, res) => sendSuccess(res, await service.register(registerSchema.parse(req.body)), 201));
  router.post('/login', async (req, res) => sendSuccess(res, await service.login(loginSchema.parse(req.body))));
  return router;
}
