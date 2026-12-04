import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import request from 'supertest';
import { createTestOrderApp, signBuyerToken } from './helpers.js';

it('enforces health, auth/role guards, implemented placement/queries, and 501 for unmounted lifecycle endpoints', async () => {
  const { app } = createTestOrderApp();
  await request(app).get('/health').expect(200);
  await request(app).get('/api/v1/orders').expect(401);

  const merchantOnlyToken = await signBuyerToken(randomUUID(), ['MERCHANT']);
  await request(app).get('/api/v1/orders').auth(merchantOnlyToken, { type: 'bearer' }).expect(403);

  const buyerToken = await signBuyerToken();
  const listRes = await request(app).get('/api/v1/orders').auth(buyerToken, { type: 'bearer' }).expect(200);
  expect(listRes.body.data).toEqual([]);

  const orderId = randomUUID();
  const cancelRes = await request(app)
    .put(`/api/v1/orders/${orderId}/cancellation`)
    .auth(buyerToken, { type: 'bearer' })
    .send({})
    .expect(501);
  expect(cancelRes.body.error.code).toBe('NOT_IMPLEMENTED');

  const pickupRes = await request(app)
    .put(`/api/v1/orders/${orderId}/pickup`)
    .auth(buyerToken, { type: 'bearer' })
    .send({})
    .expect(501);
  expect(pickupRes.body.error.code).toBe('NOT_IMPLEMENTED');
});
