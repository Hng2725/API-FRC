import { Pool } from 'pg';
import { createTokenService, jsonLogger, readPort, requiredEnv, startHttpServer } from '@frc/common';
import { createCatalogApp } from './app.js';
import { migrate } from './migrate.js';

const pool = new Pool({ connectionString: requiredEnv('DATABASE_URL'), connectionTimeoutMillis: 2000, query_timeout: 5000, max: 10 });
pool.on('error', () => jsonLogger({ service: 'catalog', event: 'database_pool_error' }));
try {
  const tokens = createTokenService(requiredEnv('JWT_SECRET'));
  const internalToken = requiredEnv('INTERNAL_SERVICE_TOKEN');
  await migrate(pool);
  startHttpServer(createCatalogApp({ tokens, internalToken, healthCheck: async () => { await pool.query('SELECT 1'); } }), readPort(), () => pool.end());
} catch { jsonLogger({ service: 'catalog', event: 'startup_failed' }); await pool.end(); process.exitCode = 1; }
