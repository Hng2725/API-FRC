import { expect, it } from 'vitest';
import request from 'supertest';
import { createTokenService } from '@frc/common';
import { createCatalogApp } from '../src/app.js';

const app = () => createCatalogApp({ tokens: createTokenService('catalog-test-secret-at-least-32-bytes'), internalToken: 'internal-test-token', healthCheck: async () => {}, logger: () => {} });
it('reports DB health but does not pretend Catalog business has been implemented', async () => {
  await request(app()).get('/health').expect(200);
  const response = await request(app()).get('/api/v1/offers').expect(501);
  expect(response.body.error.code).toBe('NOT_IMPLEMENTED');
});
it('still guards merchant and internal routes at the service boundary', async () => {
  await request(app()).post('/api/v1/offers').send({}).expect(401);
  await request(app()).put('/internal/reservations/any').send({}).expect(401);
  await request(app()).put('/internal/reservations/any').set('X-Service-Token', 'internal-test-token').send({}).expect(501);
});
