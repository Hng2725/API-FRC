import { randomUUID } from 'node:crypto';
import { compare, hash } from 'bcryptjs';
import { ApiError, type TokenService } from '@frc/common';
import { EmailConflictError, type UserRepository } from '../users/types.js';
import { publicUser } from '../users/service.js';
import type { LoginInput, RegisterInput } from './dto.js';

export class AuthService {
  constructor(private readonly users: UserRepository, private readonly tokens: TokenService, private readonly rounds = 12) {}
  async register(input: RegisterInput) {
    const passwordHash = await hash(input.password, this.rounds);
    try {
      const user = await this.users.create({ id: randomUUID(), email: input.email, displayName: input.displayName, passwordHash, roles: input.accountType === 'MERCHANT' ? ['BUYER', 'MERCHANT'] : ['BUYER'] });
      return publicUser(user);
    } catch (error) {
      if (error instanceof EmailConflictError) throw new ApiError(409, 'EMAIL_ALREADY_EXISTS', 'Email is already registered.');
      throw error;
    }
  }
  async login(input: LoginInput) {
    const user = await this.users.findByEmail(input.email);
    if (!user || !(await compare(input.password, user.passwordHash))) throw new ApiError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
    return { accessToken: await this.tokens.sign({ userId: user.id, roles: user.roles }), expiresIn: 3600, user: publicUser(user) };
  }
}
