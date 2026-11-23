import { createServiceApp, finishApp, requireAuth, type TokenService, type Logger } from '@frc/common';
import type { UserRepository } from './modules/users/types.js';
import { AuthService } from './modules/auth/service.js';
import { UsersService } from './modules/users/service.js';
import { createAuthRouter } from './modules/auth/controller.js';
import { createUsersRouter } from './modules/users/controller.js';

export interface IdentityDependencies { users: UserRepository; tokens: TokenService; logger?: Logger; healthCheck: () => Promise<void>; passwordRounds?: number }
export function createIdentityApp(deps: IdentityDependencies) {
  const app = createServiceApp({ serviceName: 'identity', healthCheck: deps.healthCheck, ...(deps.logger ? { logger: deps.logger } : {}) });
  app.use('/api/v1/auth', createAuthRouter(new AuthService(deps.users, deps.tokens, deps.passwordRounds)));
  app.use('/api/v1/users', requireAuth(deps.tokens), createUsersRouter(new UsersService(deps.users)));
  return finishApp(app, deps.logger);
}
