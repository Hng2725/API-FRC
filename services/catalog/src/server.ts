import { Pool } from 'pg';
import { createTokenService, jsonLogger, logStartupFailure, readPort, requiredEnv, startHttpServer, type StartupPhase } from '@frc/common';
import { createCatalogApp } from './app.js';
import { migrate } from './migrate.js';

let pool: Pool | undefined;
let phase: StartupPhase = 'configuration';
try {
  const tokens = createTokenService(requiredEnv('JWT_SECRET'));
  const internalToken = requiredEnv('INTERNAL_SERVICE_TOKEN');
  const port = readPort();
  const database = new Pool({ connectionString: requiredEnv('DATABASE_URL'), connectionTimeoutMillis: 2000, query_timeout: 5000, max: 10 });
  pool = database;
  database.on('error', () => jsonLogger({ service: 'catalog', event: 'database_pool_error' }));
  phase = 'migration'; await migrate(database);
  phase = 'listen'; startHttpServer(createCatalogApp({ tokens, internalToken, healthCheck: async () => { await database.query('SELECT 1'); } }), port, () => database.end());
} catch (error) { logStartupFailure('catalog', phase, error); await pool?.end(); process.exitCode = 1; }
