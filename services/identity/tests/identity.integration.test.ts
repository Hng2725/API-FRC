import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import request from 'supertest';
import SwaggerParser from '@apidevtools/swagger-parser';
import { Ajv } from 'ajv';
import formats from 'ajv-formats';
import { createTokenService, isRecord } from '@frc/common';
import { createIdentityApp } from '../src/app.js';
import { PostgresUsers } from '../src/modules/users/repository.js';
import { migrate } from '../src/migrate.js';
import { seed } from '../src/seed.js';

const connectionString = process.env.IDENTITY_TEST_DATABASE_URL;
if (!connectionString || !new URL(connectionString).pathname.endsWith('_test')) throw new Error('Integration requires an isolated IDENTITY_TEST_DATABASE_URL ending in _test. Never use the demo DB.');
const pool = new Pool({ connectionString, connectionTimeoutMillis: 2000, query_timeout: 5000 });
const tokens = createTokenService('integration-test-secret-at-least-32-bytes');
const app = createIdentityApp({ users: new PostgresUsers(pool), tokens, healthCheck: async () => { await pool.query('SELECT 1'); }, logger: () => {}, passwordRounds: 4 });
const input = () => ({ email: `${randomUUID()}@example.net`, password: 'IntegrationPass123!', displayName: 'Integration', accountType: 'BUYER' });
beforeAll(async () => { await migrate(pool); });
afterAll(async () => { await pool.end(); });
describe('Identity PostgreSQL integration', () => {
  it('enforces BR01 for simultaneous normalized registrations in PostgreSQL', async () => {
    const user = input();
    const responses = await Promise.all([
      request(app).post('/api/v1/auth/register').send(user),
      request(app).post('/api/v1/auth/register').send({ ...user, email: ` ${user.email.toUpperCase()} ` }),
    ]);
    expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
    expect(responses.find(response => response.status === 409)?.body.error.code).toBe('EMAIL_ALREADY_EXISTS');
    const rows = await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM users WHERE email=$1', [user.email]);
    expect(rows.rows[0]?.count).toBe(1);
  });
  it('persists a hashed password and verifies a real login/profile update', async () => {
    const user = input();
    await request(app).post('/api/v1/auth/register').send(user).expect(201);
    const stored = await new PostgresUsers(pool).findByEmail(user.email);
    expect(stored?.passwordHash).toMatch(/^\$2[aby]\$/); expect(stored?.passwordHash).not.toContain(user.password);
    const login = await request(app).post('/api/v1/auth/login').send({ email: user.email, password: user.password }).expect(200);
    const token = String(login.body.data.accessToken);
    await request(app).patch('/api/v1/users/me').auth(token, { type: 'bearer' }).send({ displayName: 'Persisted name' }).expect(200);
    expect((await new PostgresUsers(pool).findByEmail(user.email))?.displayName).toBe('Persisted name');
    await request(app).get('/api/v1/users/me').expect(401);
  });
  it('matches the actual User response to the dereferenced OpenAPI schema', async () => {
    const spec: unknown = await SwaggerParser.dereference(fileURLToPath(new URL('../openapi.yaml', import.meta.url)));
    if (!isRecord(spec) || !isRecord(spec.components) || !isRecord(spec.components.schemas) || !isRecord(spec.components.schemas.User)) throw new Error('User schema missing.');
    const ajv = new Ajv({ strict: false, allErrors: true });
    // ajv-formats exposes both module.exports and .default; .default is explicit under NodeNext.
    formats.default(ajv);
    const validate = ajv.compile(spec.components.schemas.User);
    const response = await request(app).post('/api/v1/auth/register').send(input()).expect(201);
    expect(validate(response.body.data), JSON.stringify(validate.errors)).toBe(true);
    expect(response.body.meta.requestId).toBe(response.headers['x-request-id']);
  });
  it('reruns migration and demo seed without resetting existing password or profile', async () => {
    await seed(pool, 'DemoPass123!');
    const fixtures = JSON.parse(await readFile(new URL('../../../fixtures/demo-accounts.json', import.meta.url), 'utf8')) as { id: string }[];
    const first = fixtures[0]; if (!first) throw new Error('Demo fixture missing.');
    const repo = new PostgresUsers(pool);
    const original = await repo.findById(first.id);
    await repo.updateDisplayName(first.id, 'Do not reset');
    await Promise.all([migrate(pool), migrate(pool)]);
    await seed(pool, 'AnotherPassword123!');
    const restored = await repo.findById(first.id);
    expect(restored?.displayName).toBe('Do not reset'); expect(restored?.passwordHash).toBe(original?.passwordHash);
  });
});
