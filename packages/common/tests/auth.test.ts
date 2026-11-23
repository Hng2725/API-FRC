import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import request from 'supertest';
import { createServiceApp, createTokenService, finishApp, requireAuth, sendSuccess } from '../src/index.js';

const secret = 'test-only-jwt-secret-at-least-32-characters';
const actor = { userId: randomUUID(), roles: ['BUYER'] as ['BUYER'] };
function app() {
  const result = createServiceApp({ serviceName: 'test', logger: () => {} });
  result.get('/protected', requireAuth(createTokenService(secret), 'MERCHANT'), (_req, res) => sendSuccess(res, 'ok'));
  return finishApp(result, () => {});
}
describe('JWT policy', () => {
  it('signs and verifies identity claims', async () => {
    const tokens = createTokenService(secret);
    expect(await tokens.verify(await tokens.sign(actor))).toEqual(actor);
  });
  it('rejects a signature from another secret', async () => {
    await expect(createTokenService(secret).verify(await createTokenService('different-secret-that-is-long-enough').sign(actor))).rejects.toThrow();
  });
  it('rejects expired tokens', async () => {
    const token = await new SignJWT({ roles: actor.roles }).setProtectedHeader({ alg: 'HS256' }).setSubject(actor.userId).setIssuer('frc-identity').setAudience('frc-api').setIssuedAt().setExpirationTime(0).sign(new TextEncoder().encode(secret));
    await expect(createTokenService(secret).verify(token)).rejects.toMatchObject({ code: 'ERR_JWT_EXPIRED', claim: 'exp' });
  });
  it('rejects tokens issued for a different audience', async () => {
    const token = await new SignJWT({ roles: actor.roles }).setProtectedHeader({ alg: 'HS256' }).setSubject(actor.userId).setIssuer('frc-identity').setAudience('another-api').setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
    await expect(createTokenService(secret).verify(token)).rejects.toMatchObject({ claim: 'aud' });
  });
  it('returns 401 when the token is missing', async () => { expect((await request(app()).get('/protected')).status).toBe(401); });
  it('returns 403 when the verified actor lacks the required role', async () => {
    expect((await request(app()).get('/protected').auth(await createTokenService(secret).sign(actor), { type: 'bearer' })).status).toBe(403);
  });
});
