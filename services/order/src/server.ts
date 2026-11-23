import { Pool } from 'pg';
import { createTokenService, jsonLogger, readPort, requiredEnv, startHttpServer } from '@frc/common';
import { createOrderApp } from './app.js';
import { migrate } from './migrate.js';

const pool = new Pool({ connectionString: requiredEnv('DATABASE_URL'), connectionTimeoutMillis: 2000, query_timeout: 5000, max: 10 });
pool.on('error', () => jsonLogger({ service: 'order', event: 'database_pool_error' }));
try {
  const tokens = createTokenService(requiredEnv('JWT_SECRET'));
  await migrate(pool);
  startHttpServer(createOrderApp({ tokens, healthCheck: async () => { await pool.query('SELECT 1'); } }), readPort(), () => pool.end());
} catch { jsonLogger({ service: 'order', event: 'startup_failed' }); await pool.end(); process.exitCode = 1; }
