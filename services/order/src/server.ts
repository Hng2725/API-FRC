import { Pool } from 'pg';
import {
  createTokenService,
  jsonLogger,
  logStartupFailure,
  readPort,
  requiredEnv,
  startHttpServer,
  systemClock,
  type StartupPhase,
} from '@frc/common';
import { createOrderApp } from './app.js';
import { HttpCatalogClient } from './clients/catalog-client.js';
import { migrate } from './migrate.js';
import { createLifecycleRouter, reconcileCancellations } from './modules/lifecycle/index.js';
import { PostgresOrderPlacement } from './modules/placement/repository.js';
import { PostgresOrderQueries } from './modules/queries/repository.js';
import { seed } from './seed.js';
import { createOrderDispatcher, type OrderDispatcher } from './workers/dispatcher.js';

function readServiceOrigin(name: string): string {
  const raw = requiredEnv(name);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} must be an HTTP origin without credentials or path.`);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`${name} must be an HTTP origin without credentials or path.`);
  }
  return url.origin;
}

let pool: Pool | undefined;
let dispatcher: OrderDispatcher | undefined;
let phase: StartupPhase = 'configuration';
try {
  const tokens = createTokenService(requiredEnv('JWT_SECRET'));
  const port = readPort();
  const catalogUrl = readServiceOrigin('CATALOG_URL');
  const internalToken = requiredEnv('INTERNAL_SERVICE_TOKEN');
  const shouldSeed = process.env.SEED_DEMO !== 'false';
  const database = new Pool({
    connectionString: requiredEnv('DATABASE_URL'),
    connectionTimeoutMillis: 2000,
    query_timeout: 5000,
    max: 10,
  });
  pool = database;
  database.on('error', () => jsonLogger({ service: 'order', event: 'database_pool_error' }));

  phase = 'migration';
  await migrate(database);

  if (shouldSeed) {
    phase = 'seed';
    await seed(database);
  }

  const catalog = new HttpCatalogClient({
    baseUrl: catalogUrl,
    internalToken,
    logger: jsonLogger,
  });
  const queries = new PostgresOrderQueries(database);
  const placement = new PostgresOrderPlacement(database);

  dispatcher = createOrderDispatcher({
    placement: {
      repository: placement,
      catalog,
      clock: systemClock,
      logger: jsonLogger,
    },
    lifecycle: {
      deps: { db: database, catalog, clock: systemClock },
      reconcileCancellations,
    },
    logger: jsonLogger,
  });

  const app = createOrderApp({
    tokens,
    queries,
    placement,
    catalog,
    clock: systemClock,
    healthCheck: async () => { await database.query('SELECT 1'); },
    logger: jsonLogger,
    lifecycle: {
      deps: { db: database, catalog, clock: systemClock },
      createRouter: createLifecycleRouter,
    },
  });

  const activeDispatcher = dispatcher;
  const haltTimer = () => { activeDispatcher.stopTimer(); };
  process.once('SIGTERM', haltTimer);
  process.once('SIGINT', haltTimer);
  phase = 'listen';
  startHttpServer(app, port, async () => {
    await activeDispatcher.stop();
    await database.end();
  });
  activeDispatcher.start({ runImmediately: true });
} catch (error) {
  await dispatcher?.stop();
  logStartupFailure('order', phase, error);
  await pool?.end();
  process.exitCode = 1;
}
