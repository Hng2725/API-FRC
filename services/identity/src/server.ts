import { Pool } from 'pg';
import { createTokenService, jsonLogger, readPort, requiredEnv, startHttpServer } from '@frc/common';
import { createIdentityApp } from './app.js';
import { migrate } from './migrate.js';
import { seed } from './seed.js';
import { PostgresUsers } from './modules/users/repository.js';

const pool = new Pool({ connectionString: requiredEnv('DATABASE_URL'), connectionTimeoutMillis: 2000, query_timeout: 5000, max: 10 });
pool.on('error', () => jsonLogger({ service: 'identity', event: 'database_pool_error' }));
try {
  const tokens = createTokenService(requiredEnv('JWT_SECRET'));
  await migrate(pool);
  if (process.env.SEED_DEMO === 'true') await seed(pool, requiredEnv('DEMO_PASSWORD'));
  const app = createIdentityApp({ users: new PostgresUsers(pool), tokens, healthCheck: async () => { await pool.query('SELECT 1'); } });
  startHttpServer(app, readPort(), () => pool.end());
} catch { jsonLogger({ service: 'identity', event: 'startup_failed' }); await pool.end(); process.exitCode = 1; }
