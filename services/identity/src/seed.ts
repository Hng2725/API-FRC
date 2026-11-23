import { readFile } from 'node:fs/promises';
import { hash } from 'bcryptjs';
import type { Pool } from 'pg';
import { z } from 'zod';

const accountsSchema = z.array(z.object({ id: z.uuid(), email: z.email(), displayName: z.string(), roles: z.array(z.enum(['BUYER', 'MERCHANT'])) }));
export async function seed(pool: Pool, password: string): Promise<void> {
  const accounts = accountsSchema.parse(JSON.parse(await readFile(new URL('../../../fixtures/demo-accounts.json', import.meta.url), 'utf8')));
  const passwordHash = await hash(password, 12);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const account of accounts) {
      await client.query('INSERT INTO users(id,email,display_name,password_hash,roles) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [account.id, account.email, account.displayName, passwordHash, account.roles]);
    }
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
