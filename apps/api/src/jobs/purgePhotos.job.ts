import type { Pool } from 'pg';
import type { Storage } from '../services/storage.service.js';

/**
 * §6.6 — nightly photo retention.
 *
 * Deletes objects past photo_expires_at and nulls the key. ALERT IF IT FAILS: selfies
 * are the only thing that can fill the disk (§11 capacity), and a purge that has been
 * quietly failing for weeks is both a storage bill and a DPDP problem — the retention
 * period is a promise made in the privacy policy, not a preference.
 *
 * The object is deleted BEFORE the key is nulled. The other order loses the key while
 * the object survives, which means an orphan nothing will ever clean up.
 */

export interface PurgeResult {
  companyId: string;
  candidates: number;
  deleted: number;
  /** Objects the storage layer would not delete; their rows keep their keys. */
  failed: number;
}

export async function runPurgePhotos(
  pool: Pool,
  storage: Storage,
  log: (message: string, meta?: Record<string, unknown>) => void = () => {},
): Promise<PurgeResult[]> {
  const { rows: companies } = await pool.query<{ id: string }>(
    `SELECT id FROM companies WHERE status <> 'deleted'`,
  );

  const results: PurgeResult[] = [];

  for (const company of companies) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.role', 'system', true)`,
        [company.id],
      );

      // Bounded: a first run after a long outage should not try to delete a year of
      // objects in one transaction.
      const { rows: expired } = await client.query<{ id: string; photo_key: string }>(
        `SELECT id, photo_key FROM punches
          WHERE photo_key IS NOT NULL AND photo_expires_at < now()
          ORDER BY photo_expires_at ASC
          LIMIT 500`,
      );

      if (expired.length === 0) {
        await client.query('COMMIT');
        results.push({ companyId: company.id, candidates: 0, deleted: 0, failed: 0 });
        continue;
      }

      const deletedKeys = new Set(await storage.deleteObjects(expired.map((r) => r.photo_key)));

      // Matched BY KEY, not by position or count.
      //
      // Taking `expired.slice(0, deletedCount)` assumes the successes are a prefix of
      // the input. They are not: if the third of five objects fails, that slice
      // blanks the third row's key while its object is still in the bucket — an
      // orphan nothing will ever find again — and leaves the fifth row pointing at an
      // object that has been deleted.
      const clearable = expired.filter((r) => deletedKeys.has(r.photo_key)).map((r) => r.id);
      if (clearable.length > 0) {
        await client.query(
          `UPDATE punches SET photo_key = NULL, photo_expires_at = NULL WHERE id = ANY($1)`,
          [clearable],
        );
      }

      await client.query('COMMIT');

      const deletedCount = clearable.length;
      const failed = expired.length - deletedCount;
      results.push({
        companyId: company.id,
        candidates: expired.length,
        deleted: deletedCount,
        failed,
      });

      if (failed > 0) {
        log('ALERT: photo purge could not delete every expired object', {
          companyId: company.id,
          failed,
        });
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      log('ALERT: photo purge failed for company', {
        companyId: company.id,
        error: String((err as Error).message),
      });
    } finally {
      client.release();
    }
  }

  return results;
}
