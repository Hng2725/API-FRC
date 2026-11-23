import { Pool } from 'pg';
import { createTokenService, jsonLogger, logStartupFailure, readPort, requiredEnv, startHttpServer, type StartupPhase } from '@frc/common';
import { createIdentityApp } from './app.js';
import { migrate } from './migrate.js';
import { seed } from './seed.js';
import { PostgresUsers } from './modules/users/repository.js';

let pool: Pool | undefined;
let phase: StartupPhase = 'configuration';
try {
  const tokens = createTokenService(requiredEnv('JWT_SECRET'));
  const port = readPort();
  const demoPassword = process.env.SEED_DEMO === 'true' ? requiredEnv('DEMO_PASSWORD') : undefined;
  const database = new Pool({ connectionString: requiredEnv('DATABASE_URL'), connectionTimeoutMillis: 2000, query_timeout: 5000, max: 10 });
  pool = database;
  database.on('error', () => jsonLogger({ service: 'identity', event: 'database_pool_error' }));
  phase = 'migration'; await migrate(database);
  if (demoPassword !== undefined) { phase = 'seed'; await seed(database, demoPassword); }
  const app = createIdentityApp({ users: new PostgresUsers(database), tokens, healthCheck: async () => { await database.query('SELECT 1'); } });
  phase = 'listen'; startHttpServer(app, port, () => database.end());
} catch (error) { logStartupFailure('identity', phase, error); await pool?.end(); process.exitCode = 1; }
