import { afterAll, expect, it } from 'vitest';
import { Pool } from 'pg';
import request from 'supertest';
import { createTokenService } from '@frc/common';
import { createOrderApp } from '../src/app.js';
import { migrate } from '../src/migrate.js';
import { PostgresOrderPlacement } from '../src/modules/placement/repository.js';
import { PostgresOrderQueries } from '../src/modules/queries/repository.js';
import { FakeCatalogClient } from './helpers.js';

const connectionString = process.env.ORDER_TEST_DATABASE_URL;
if (!connectionString || !new URL(connectionString).pathname.endsWith('_test')) {
  throw new Error('An isolated ORDER_TEST_DATABASE_URL is required.');
}
const pool = new Pool({ connectionString, connectionTimeoutMillis: 2000 });
afterAll(() => pool.end());

it('migrates the Order database and checks its own DB health', async () => {
  await migrate(pool);
  const app = createOrderApp({
    tokens: createTokenService('order-integration-test-secret-32-bytes'),
    queries: new PostgresOrderQueries(pool),
    placement: new PostgresOrderPlacement(pool),
    catalog: new FakeCatalogClient(),
    healthCheck: async () => { await pool.query('SELECT 1'); },
    logger: () => {},
  });
  const response = await request(app).get('/health').expect(200);
  expect(response.body.data.service).toBe('order');
});
