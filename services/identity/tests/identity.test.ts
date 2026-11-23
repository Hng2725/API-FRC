import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createTokenService } from '@frc/common';
import { createIdentityApp } from '../src/app.js';
import { MemoryUsers } from './helpers.js';

const secret = 'identity-unit-test-secret-at-least-32-bytes';
const input = { email: 'person@example.net', password: 'TestPass123!', displayName: 'Buyer', accountType: 'BUYER' };
let users: MemoryUsers;
function app() { return createIdentityApp({ users, tokens: createTokenService(secret), healthCheck: async () => {}, logger: () => {}, passwordRounds: 4 }); }
async function registerAndLogin() {
  await request(app()).post('/api/v1/auth/register').send(input).expect(201);
  const login = await request(app()).post('/api/v1/auth/login').send({ email: input.email, password: input.password }).expect(200);
  return login.body.data.accessToken as string;
}
beforeEach(() => { users = new MemoryUsers(); });
describe('Identity HTTP', () => {
  it('registers an outside-school email with BUYER and never returns a password hash', async () => {
    const response = await request(app()).post('/api/v1/auth/register').send({ ...input, email: '  PERSON@Example.NET ' });
    expect(response.status).toBe(201); expect(response.body.data.email).toBe('person@example.net'); expect(response.body.data.roles).toEqual(['BUYER']);
    expect(response.body.data.passwordHash).toBeUndefined(); expect([...users.records.values()][0]?.passwordHash).not.toBe(input.password);
  });
  it('gives a merchant both BUYER and MERCHANT roles', async () => {
    const response = await request(app()).post('/api/v1/auth/register').send({ ...input, accountType: 'MERCHANT' });
    expect(response.status).toBe(201); expect(response.body.data.roles).toEqual(['BUYER', 'MERCHANT']);
  });
  it('rejects a normalized duplicate email with a stable business error', async () => {
    await request(app()).post('/api/v1/auth/register').send(input).expect(201);
    const duplicate = await request(app()).post('/api/v1/auth/register').send({ ...input, email: ' PERSON@EXAMPLE.NET ' });
    expect(duplicate.status).toBe(409); expect(duplicate.body.error.code).toBe('EMAIL_ALREADY_EXISTS');
  });
  it('rejects unknown register fields and invalid passwords', async () => {
    await request(app()).post('/api/v1/auth/register').send({ ...input, roles: ['MERCHANT'] }).expect(400);
    await request(app()).post('/api/v1/auth/register').send({ ...input, password: 'short' }).expect(400);
    await request(app()).post('/api/v1/auth/register').send({ ...input, password: 'a'.repeat(73) }).expect(400);
  });
  it('returns the same credential error for a missing user or wrong password', async () => {
    await registerAndLogin();
    const wrong = await request(app()).post('/api/v1/auth/login').send({ email: input.email, password: 'wrong-password' });
    const missing = await request(app()).post('/api/v1/auth/login').send({ email: 'missing@example.net', password: 'wrong-password' });
    expect(wrong.status).toBe(401); expect(missing.status).toBe(401); expect(wrong.body.error).toEqual(missing.body.error);
  });
  it('reads and changes only the authenticated profile displayName', async () => {
    const token = await registerAndLogin();
    const me = await request(app()).get('/api/v1/users/me').auth(token, { type: 'bearer' }).expect(200);
    expect(me.body.data.email).toBe(input.email);
    const changed = await request(app()).patch('/api/v1/users/me').auth(token, { type: 'bearer' }).send({ displayName: 'New name' }).expect(200);
    expect(changed.body.data.displayName).toBe('New name'); expect(changed.body.data.passwordHash).toBeUndefined();
    await request(app()).patch('/api/v1/users/me').auth(token, { type: 'bearer' }).send({ displayName: 'X', roles: ['MERCHANT'] }).expect(400);
    await request(app()).patch('/api/v1/users/me').auth(token, { type: 'bearer' }).send({ email: 'new@example.net' }).expect(400);
  });
  it('requires authentication and returns 404 when the token user no longer exists', async () => {
    await request(app()).get('/api/v1/users/me').expect(401);
    const token = await createTokenService(secret).sign({ userId: randomUUID(), roles: ['BUYER'] });
    await request(app()).get('/api/v1/users/me').auth(token, { type: 'bearer' }).expect(404);
  });
  it('returns JSON errors for malformed JSON and does not leak body content', async () => {
    const response = await request(app()).post('/api/v1/auth/register').set('Content-Type', 'application/json').send('{"password":"secret",');
    expect(response.status).toBe(400); expect(response.body.error.code).toBe('INVALID_JSON'); expect(JSON.stringify(response.body)).not.toContain('secret');
  });
});
