import { EmailConflictError, type NewUser, type UserRecord, type UserRepository } from '../src/modules/users/types.js';

// Test double only. Production always constructs a PostgreSQL repository.
export class MemoryUsers implements UserRepository {
  readonly records = new Map<string, UserRecord>();
  async create(input: NewUser): Promise<UserRecord> {
    if ([...this.records.values()].some(user => user.email === input.email)) throw new EmailConflictError();
    const user = { ...input, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    this.records.set(user.id, user); return user;
  }
  async findByEmail(email: string) { return [...this.records.values()].find(user => user.email === email) ?? null; }
  async findById(id: string) { return this.records.get(id) ?? null; }
  async updateDisplayName(id: string, displayName: string) {
    const user = this.records.get(id); if (!user) return null;
    const updated = { ...user, displayName, updatedAt: new Date().toISOString() }; this.records.set(id, updated); return updated;
  }
}
