import { z } from 'zod';

const email = z.string().trim().toLowerCase().email().max(254);
const password = z.string().min(8).refine(value => Buffer.byteLength(value, 'utf8') <= 72, 'Password must be at most 72 UTF-8 bytes.');
export const displayNameSchema = z.string().trim().min(1).max(120);
export const registerSchema = z.object({ email, password, displayName: displayNameSchema, accountType: z.enum(['BUYER', 'MERCHANT']) }).strict();
export const loginSchema = z.object({ email, password }).strict();
export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
