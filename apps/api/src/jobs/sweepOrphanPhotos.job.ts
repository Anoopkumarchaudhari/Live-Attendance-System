import type { Pool } from 'pg';
import type { Storage } from '../services/storage.service.js';

/**
 * Nightly: deletes punch photos that no punch names.
 *
 * WHERE THEY COME FROM. The phone uploads the selfie straight to object storage first
 * (invariant 9), then sends the key with the punch. A punch that is then refused —
 * outside the fence, a face that does not match, a double tap, a dropped connection
 * between the two steps — leaves its photo in the bucket with no row. The retention
 * purge (purgePhotos) works from rows, so it never saw these: they were kept forever,
 * which is both a storage bill and a broken promise about how long a face is kept.
 *
 * HOW. For each company and each day in the window, list `punches/{company}/{day}/` and
 * delete every key no punch row names. Only punch photos — profile photos, logos and
 * letter images live under other prefixes and are never listed here.
 *
 * WHY A WEEK OF GRACE. A photo can legitimately arrive before its row by more than the
 * upload URL's five minutes: when PostgreSQL is down the punch waits in the API's SQLite
 * outbox and is written when the database is back. Seven days is far longer than any
 * outage we would sit through, and the photo is kept for ninety anyway.
 *
 * WHY A WINDOW, not one day: a night the job did not run (a deploy, a restart at the
 * wrong minute) would otherwise leave that day's orphans behind for good.
 */

export const ORPHAN_GRACE_DAYS = 7;
export const ORPHAN_WINDOW_DAYS = 3;

/** Bounded per query so one huge day cannot become one huge statement. */
const LOOKUP_BATCH = 1_000;

export interface SweepResult {
  companyId: string;
  listed: number;
  deleted: number;
  /** Orphans the storage layer would not delete — retried on the next run. */
  failed: number;
}

/** The `yyyy-mm-dd` days swept on a run at `now`: GRACE … GRACE+WINDOW-1 days back (UTC). */
export function sweepDays(now: Date): string[] {
  const days: string[] = [];
  for (let back = ORPHAN_GRACE_DAYS; back < ORPHAN_GRACE_DAYS + ORPHAN_WINDOW_DAYS; back++) {
    days.push(new Date(now.getTime() - back * 24 * 60 * 60 * 1000).toISOString().slice(0, 10));
  }
  return days;
}

export async function runSweepOrphanPhotos(
  pool: Pool,
  storage: Storage,
  now: Date = new Date(),
  log: (message: string, meta?: Record<string, unknown>) => void = () => {},
): Promise<SweepResult[]> {
  /*
   * Deleted companies included: their photos are owed deletion more than anyone's. The
   * rows (and their keys) go with the company, so every object left under its prefix is
   * by definition named by nothing.
   */
  const { rows: companies } = await pool.query<{ id: string }>(`SELECT id FROM companies`);
  const days = sweepDays(now);
  const results: SweepResult[] = [];

  for (const company of companies) {
    const result: SweepResult = { companyId: company.id, listed: 0, deleted: 0, failed: 0 };
    try {
      for (const day of days) {
        const keys = await storage.listKeys(`punches/${company.id}/${day}/`);
        if (keys.length === 0) continue;
        result.listed += keys.length;

        const named = await namedKeys(pool, company.id, keys);
        const orphans = keys.filter((k) => !named.has(k));
        if (orphans.length === 0) continue;

        const deleted = await storage.deleteObjects(orphans);
        result.deleted += deleted.length;
        result.failed += orphans.length - deleted.length;
      }
    } catch (err) {
      log('ALERT: orphan photo sweep failed for company', {
        companyId: company.id,
        error: String((err as Error).message),
      });
    }
    results.push(result);
  }

  return results;
}

/** The subset of `keys` some punch of this company still names. */
async function namedKeys(pool: Pool, companyId: string, keys: string[]): Promise<Set<string>> {
  const named = new Set<string>();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // As the system, scoped to this company — the same context the retention purge uses.
    await client.query(
      `SELECT set_config('app.company_id', $1, true),
              set_config('app.role', 'system', true)`,
      [companyId],
    );
    for (let i = 0; i < keys.length; i += LOOKUP_BATCH) {
      const { rows } = await client.query<{ photo_key: string }>(
        `SELECT photo_key FROM punches WHERE photo_key = ANY($1::text[])`,
        [keys.slice(i, i + LOOKUP_BATCH)],
      );
      for (const row of rows) named.add(row.photo_key);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return named;
}
