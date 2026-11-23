import { expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createTokenService } from '@frc/common';
import { createOrderApp } from '../src/app.js';

it('guards the future Order API and explicitly reports it as unfinished', async () => {
  const tokens = createTokenService('order-test-secret-at-least-32-bytes');
  const app = createOrderApp({ tokens, healthCheck: async () => {}, logger: () => {} });
  await request(app).get('/health').expect(200);
  await request(app).get('/api/v1/orders').expect(401);
  const response = await request(app).get('/api/v1/orders').auth(await tokens.sign({ userId: randomUUID(), roles: ['BUYER'] }), { type: 'bearer' }).expect(501);
  expect(response.body.error.code).toBe('NOT_IMPLEMENTED');
});
