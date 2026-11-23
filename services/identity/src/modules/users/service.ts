import { ApiError } from '@frc/common';
import type { PublicUser, UserRecord, UserRepository } from './types.js';

export function publicUser(user: UserRecord): PublicUser {
  return { id: user.id, email: user.email, displayName: user.displayName, roles: user.roles, createdAt: user.createdAt, updatedAt: user.updatedAt };
}
export class UsersService {
  constructor(private readonly users: UserRepository) {}
  async findMe(id: string): Promise<PublicUser> {
    const user = await this.users.findById(id);
    if (!user) throw new ApiError(404, 'USER_NOT_FOUND', 'User not found.');
    return publicUser(user);
  }
  async updateMe(id: string, displayName: string): Promise<PublicUser> {
    const user = await this.users.updateDisplayName(id, displayName);
    if (!user) throw new ApiError(404, 'USER_NOT_FOUND', 'User not found.');
    return publicUser(user);
  }
}
