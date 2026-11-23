import type { RequestHandler } from 'express';
import { jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import { ApiError } from './http.js';
export type Role = 'BUYER' | 'MERCHANT';
export interface Actor { userId: string; roles: Role[] }
export interface TokenService { sign(actor: Actor): Promise<string>; verify(token: string): Promise<Actor> }
declare module 'express-serve-static-core' { interface Request { actor?: Actor } }
const claimsSchema = z.object({ sub: z.uuid(), roles: z.array(z.enum(['BUYER', 'MERCHANT'])).min(1), exp: z.number(), iat: z.number() });
export function createTokenService(secret: string): TokenService {
  if (Buffer.byteLength(secret) < 32) throw new Error('JWT_SECRET must have at least 32 bytes.');
  const key = new TextEncoder().encode(secret);
  return {
    sign: actor => new SignJWT({ roles: actor.roles }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setSubject(actor.userId).setIssuer('frc-identity').setAudience('frc-api').setIssuedAt().setExpirationTime('1h').sign(key),
    verify: async token => {
      const result = await jwtVerify(token, key, { algorithms: ['HS256'], issuer: 'frc-identity', audience: 'frc-api', requiredClaims: ['sub', 'iat', 'exp'] });
      const claims = claimsSchema.parse(result.payload);
      return { userId: claims.sub, roles: claims.roles };
    },
  };
}
export function requireAuth(tokens: TokenService, role?: Role): RequestHandler {
  return async (req, _res, next) => {
    const match = /^Bearer ([^\s]+)$/i.exec(req.get('Authorization') ?? '');
    if (!match?.[1]) { next(new ApiError(401, 'UNAUTHORIZED', 'A valid Bearer token is required.')); return; }
    try { req.actor = await tokens.verify(match[1]); }
    catch { next(new ApiError(401, 'UNAUTHORIZED', 'A valid Bearer token is required.')); return; }
    if (role && !req.actor.roles.includes(role)) { next(new ApiError(403, 'FORBIDDEN', 'The required role is missing.')); return; }
    next();
  };
}
