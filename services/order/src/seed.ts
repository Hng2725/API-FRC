import type { Pool } from 'pg';

/**
 * Order starts with zero pre-seeded orders so inventory and reservations stay strictly
 * consistent with Catalog, and restarts never reset or fabricate order records.
 */
export async function seed(pool: Pool): Promise<void> {
  await pool.query('SELECT 1');
}
