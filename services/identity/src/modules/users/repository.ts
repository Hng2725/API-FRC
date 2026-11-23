import { Pool } from 'pg';
import { isRecord, type Role } from '@frc/common';
import { EmailConflictError, type NewUser, type UserRecord, type UserRepository } from './types.js';

interface UserRow { id: string; email: string; displayName: string; passwordHash: string; roles: Role[]; createdAt: Date; updatedAt: Date }
const fields = 'id, email, display_name AS "displayName", password_hash AS "passwordHash", roles, created_at AS "createdAt", updated_at AS "updatedAt"';
function fromRow(row: UserRow): UserRecord { return { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() }; }
export class PostgresUsers implements UserRepository {
  constructor(private readonly pool: Pool) {}
  async create(user: NewUser): Promise<UserRecord> {
    try {
      const result = await this.pool.query<UserRow>(`INSERT INTO users (id,email,display_name,password_hash,roles) VALUES ($1,$2,$3,$4,$5) RETURNING ${fields}`, [user.id, user.email, user.displayName, user.passwordHash, user.roles]);
      const row = result.rows[0]; if (!row) throw new Error('User insert did not return a row.');
      return fromRow(row);
    } catch (error) {
      if (isRecord(error) && error.code === '23505' && error.constraint === 'users_email_key') throw new EmailConflictError();
      throw error;
    }
  }
  async findByEmail(email: string): Promise<UserRecord | null> {
    const result = await this.pool.query<UserRow>(`SELECT ${fields} FROM users WHERE email=$1`, [email]); return result.rows[0] ? fromRow(result.rows[0]) : null;
  }
  async findById(id: string): Promise<UserRecord | null> {
    const result = await this.pool.query<UserRow>(`SELECT ${fields} FROM users WHERE id=$1`, [id]); return result.rows[0] ? fromRow(result.rows[0]) : null;
  }
  async updateDisplayName(id: string, displayName: string): Promise<UserRecord | null> {
    const result = await this.pool.query<UserRow>(`UPDATE users SET display_name=$2, updated_at=now() WHERE id=$1 RETURNING ${fields}`, [id, displayName]); return result.rows[0] ? fromRow(result.rows[0]) : null;
  }
}
