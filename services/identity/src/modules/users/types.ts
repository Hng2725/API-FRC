import type { Role } from '@frc/common';

export interface UserRecord {
  id: string; email: string; displayName: string; passwordHash: string; roles: Role[]; createdAt: string; updatedAt: string;
}
export type PublicUser = Omit<UserRecord, 'passwordHash'>;
export type NewUser = Pick<UserRecord, 'id' | 'email' | 'displayName' | 'passwordHash' | 'roles'>;
export interface UserRepository {
  create(user: NewUser): Promise<UserRecord>;
  findByEmail(email: string): Promise<UserRecord | null>;
  findById(id: string): Promise<UserRecord | null>;
  updateDisplayName(id: string, displayName: string): Promise<UserRecord | null>;
}
export class EmailConflictError extends Error { constructor() { super('Email already exists.'); } }
