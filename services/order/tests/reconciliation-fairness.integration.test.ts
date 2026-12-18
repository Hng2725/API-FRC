import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { migrate } from '../src/migrate.js';
import { PostgresOrderPlacement } from '../src/modules/placement/repository.js';
import { reconcilePendingOrders } from '../src/modules/placement/reconciler.js';
import { PgLifecycleRepository } from '../src/modules/lifecycle/repository.js';
import { LifecycleService } from '../src/modules/lifecycle/service.js';
import type { CatalogClient } from '../src/contracts.js';
import { buildSnapshot, createFakeClock } from './helpers.js';

const url = process.env.ORDER_TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.endsWith('_test')) throw new Error('Fairness tests require isolated ORDER_TEST_DATABASE_URL ending in _test.');
const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 2000, query_timeout: 5000 });
let client: PoolClient;
let db: Pool;
beforeAll(async () => { await migrate(pool); });
beforeEach(async () => {
  client = await pool.connect();
  await client.query('BEGIN');
  await client.query('CREATE TEMP TABLE orders (LIKE public.orders INCLUDING ALL) ON COMMIT DROP');
  // Repositories only use query(); bind a real PostgreSQL transaction to isolate fixtures.
  db = { query: client.query.bind(client) } as unknown as Pool;
});
afterEach(async () => { await client.query('ROLLBACK'); client.release(); });
afterAll(async () => { await pool.end(); });

describe('durable reconciliation fairness', () => {
  it.each(['PENDING', 'CANCEL_PENDING'] as const)('reaches row 51 across repository restart despite 50 unknown %s rows', async status => {
    const ids = Array.from({ length: 51 }, () => randomUUID());
    const buyerId = randomUUID(); const offerId = randomUUID();
    for (const [index, id] of ids.entries()) {
      const snapshot = status === 'CANCEL_PENDING' ? buildSnapshot({ orderId: id, buyerId, offerId, quantity: 1 }) : null;
      await client.query(
        'INSERT INTO orders (id,buyer_id,offer_id,quantity,idempotency_key,request_hash,status,snapshot,cancellation_accepted_at,created_at,updated_at) VALUES ($1,$2,$3,1,$4,$4,$5,$6,$7,$8,$8)',
        [id, buyerId, offerId, id, status, snapshot, status === 'CANCEL_PENDING' ? new Date('2026-11-29T10:00:00Z') : null, new Date(Date.UTC(2000, 0, 1) + index * 1000)],
      );
    }
    const target = ids[50]!; const seen: string[] = []; const { clock } = createFakeClock();
    const catalog: CatalogClient = {
      allocate: async input => { seen.push(input.orderId); return input.orderId === target ? { kind: 'allocated', snapshot: buildSnapshot(input) } : { kind: 'unknown', reason: 'invalid_snapshot' }; },
      release: async id => { seen.push(id); return id === target ? { kind: 'released' } : { kind: 'unknown', reason: 'reservation_not_found' }; },
    };
    const tick = async () => {
      // Fresh objects reproduce restart; fairness cannot depend on an in-memory cursor.
      if (status === 'PENDING') await reconcilePendingOrders({ repository: new PostgresOrderPlacement(db), catalog, clock, logger: () => {} }, 50);
      else await new LifecycleService(new PgLifecycleRepository(db), catalog, clock, () => {}).reconcileCancellations(50);
    };
    await tick();
    expect(seen).toHaveLength(50); expect(seen).not.toContain(target);
    await tick();
    expect(seen).toContain(target);
    const row = await client.query<{ status: string }>('SELECT status FROM orders WHERE id=$1', [target]);
    expect(row.rows[0]?.status).toBe(status === 'PENDING' ? 'CONFIRMED' : 'CANCELLED');
    const old = await client.query<{ updated_at: Date }>('SELECT updated_at FROM orders WHERE id=$1', [ids[0]]);
    expect(old.rows[0]?.updated_at.toISOString()).toBe('2000-01-01T00:00:00.000Z');
  });

  it('rotates claimed rows between independent callers', async () => {
    const ids = Array.from({ length: 3 }, () => randomUUID());
    for (const [index, id] of ids.entries()) await client.query(
      "INSERT INTO orders(id,buyer_id,offer_id,quantity,idempotency_key,request_hash,status,created_at,updated_at) VALUES($1,$2,$3,1,$4,$4,'PENDING',$5,$5)",
      [id, randomUUID(), randomUUID(), id, new Date(Date.UTC(2000, 0, 1) + index * 1000)],
    );
    const [first, second] = await Promise.all([new PostgresOrderPlacement(db).listPending(1), new PostgresOrderPlacement(db).listPending(1)]);
    expect(first[0]?.id).toBe(ids[0]); expect(second[0]?.id).toBe(ids[1]);
  });
});
