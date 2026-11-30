import { Pool } from 'pg';
import { createTokenService, jsonLogger, logStartupFailure, readPort, requiredEnv, startHttpServer, systemClock, type StartupPhase } from '@frc/common';
import { createCatalogApp } from './app.js';
import { migrate } from './migrate.js';
import { seed } from './seed.js';
import { PostgresOffers } from './modules/offers/repository.js';
import { PostgresReservations } from './modules/reservations/repository.js';

function readNonNegativeIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a non-negative integer.`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw new Error(`${name} must be a non-negative integer.`);
  return value;
}

let pool: Pool | undefined;
let phase: StartupPhase = 'configuration';
try {
  const tokens = createTokenService(requiredEnv('JWT_SECRET'));
  const internalToken = requiredEnv('INTERNAL_SERVICE_TOKEN');
  const port = readPort();
  const afterReserveDelayMs = readNonNegativeIntEnv('FAULT_AFTER_RESERVE_DELAY_MS', 0);
  const shouldSeed = process.env.SEED_DEMO !== 'false';
  const database = new Pool({ connectionString: requiredEnv('DATABASE_URL'), connectionTimeoutMillis: 2000, query_timeout: 5000, max: 10 });
  pool = database;
  database.on('error', () => jsonLogger({ service: 'catalog', event: 'database_pool_error' }));
  phase = 'migration';
  await migrate(database);
  if (shouldSeed) {
    phase = 'seed';
    await seed(database, systemClock);
  }
  const app = createCatalogApp({
    offers: new PostgresOffers(database),
    reservations: new PostgresReservations(database),
    tokens,
    internalToken,
    afterReserveDelayMs,
    clock: systemClock,
    healthCheck: async () => { await database.query('SELECT 1'); },
  });
  phase = 'listen';
  startHttpServer(app, port, () => database.end());
} catch (error) {
  logStartupFailure('catalog', phase, error);
  await pool?.end();
  process.exitCode = 1;
}
