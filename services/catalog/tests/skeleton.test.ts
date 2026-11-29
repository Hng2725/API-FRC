import { expect, it } from 'vitest';
import request from 'supertest';
import { createTokenService } from '@frc/common';
import { createCatalogApp } from '../src/app.js';
import { MemoryOffers, MemoryReservations } from './helpers.js';

function app() {
  const offers = new MemoryOffers();
  return createCatalogApp({
    offers,
    reservations: new MemoryReservations(offers),
    tokens: createTokenService('catalog-test-secret-at-least-32-bytes'),
    internalToken: 'internal-test-token',
    healthCheck: async () => {},
    logger: () => {},
  });
}

it('reports DB health and serves public offer listing', async () => {
  await request(app()).get('/health').expect(200);
  const response = await request(app()).get('/api/v1/offers').expect(200);
  expect(response.body.data).toEqual([]);
  expect(response.body.meta.total).toBe(0);
});

it('guards merchant and internal routes at the service boundary', async () => {
  await request(app()).post('/api/v1/offers').send({}).expect(401);
  await request(app()).put('/internal/reservations/11111111-1111-4111-8111-111111111111').send({}).expect(401);
  await request(app())
    .put('/internal/reservations/11111111-1111-4111-8111-111111111111')
    .set('X-Service-Token', 'internal-test-token')
    .send({})
    .expect(400);
});
