import { afterAll, expect, it } from 'vitest';
import { Pool } from 'pg';
import request from 'supertest';
import { createTokenService } from '@frc/common';
import { createCatalogApp } from '../src/app.js';
import { migrate } from '../src/migrate.js';
import { PostgresOffers } from '../src/modules/offers/repository.js';
import { PostgresReservations } from '../src/modules/reservations/repository.js';

const connectionString = process.env.CATALOG_TEST_DATABASE_URL;
if (!connectionString || !new URL(connectionString).pathname.endsWith('_test')) {
  throw new Error('An isolated CATALOG_TEST_DATABASE_URL is required.');
}
const pool = new Pool({ connectionString, connectionTimeoutMillis: 2000 });
afterAll(() => pool.end());

it('migrates the Catalog database, checks DB health, and serves offers', async () => {
  await migrate(pool);
  const app = createCatalogApp({
    offers: new PostgresOffers(pool),
    reservations: new PostgresReservations(pool),
    tokens: createTokenService('catalog-integration-test-secret-32-bytes'),
    internalToken: 'test-only',
    healthCheck: async () => { await pool.query('SELECT 1'); },
    logger: () => {},
  });
  const response = await request(app).get('/health').expect(200);
  expect(response.body.data.service).toBe('catalog');
  await request(app).get('/api/v1/offers').expect(200);
});
