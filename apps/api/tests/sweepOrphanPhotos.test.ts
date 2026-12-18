import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import {
  ORPHAN_GRACE_DAYS,
  ORPHAN_WINDOW_DAYS,
  runSweepOrphanPhotos,
  sweepDays,
} from '../src/jobs/sweepOrphanPhotos.job.js';
import type { Storage } from '../src/services/storage.service.js';

/**
 * The orphan sweep deletes objects, so what is pinned here is what it must NOT delete:
 * a photo some punch still names, a photo younger than the grace period, and anything at
 * all when it could not ask the database.
 */

const COMPANY = '11111111-1111-1111-1111-111111111111';
const NOW = new Date('2026-12-18T20:00:00Z');

function key(day: string, n: number): string {
  return `punches/${COMPANY}/${day}/0000000${n}-0000-0000-0000-000000000000.jpg`;
}

/** A pool whose punches table names exactly `named`, or whose lookups fail. */
function fakePool(named: string[], opts: { lookupFails?: boolean } = {}): Pool {
  const client = {
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM punches')) {
        if (opts.lookupFails) throw new Error('database unreachable');
        const asked = params?.[0] as string[];
        return { rows: asked.filter((k) => named.includes(k)).map((photo_key) => ({ photo_key })) };
      }
      return { rows: [] };
    }),
    release: vi.fn(),
  };
  return {
    query: vi.fn(async () => ({ rows: [{ id: COMPANY }] })),
    connect: vi.fn(async () => client),
  } as unknown as Pool;
}

function fakeStorage(objects: string[], refuse: string[] = []) {
  const deleted: string[] = [];
  const storage = {
    listKeys: vi.fn(async (prefix: string) => objects.filter((k) => k.startsWith(prefix))),
    deleteObjects: vi.fn(async (keys: string[]) => {
      const ok = keys.filter((k) => !refuse.includes(k));
      deleted.push(...ok);
      return ok;
    }),
  } as unknown as Storage;
  return { storage, deleted };
}

describe('sweepDays', () => {
  it('starts a full grace period back and covers the window', () => {
    const days = sweepDays(NOW);
    expect(days).toHaveLength(ORPHAN_WINDOW_DAYS);
    expect(days[0]).toBe('2026-12-11');
    expect(days.at(-1)).toBe('2026-12-09');
    expect(ORPHAN_GRACE_DAYS).toBeGreaterThanOrEqual(7);
  });
});

describe('runSweepOrphanPhotos', () => {
  const day = sweepDays(NOW)[0] ?? '';

  it('deletes only the photos no punch names', async () => {
    const kept = key(day, 1);
    const orphan = key(day, 2);
    const { storage, deleted } = fakeStorage([kept, orphan]);

    const [result] = await runSweepOrphanPhotos(fakePool([kept]), storage, NOW);

    expect(deleted).toEqual([orphan]);
    expect(result).toEqual({ companyId: COMPANY, listed: 2, deleted: 1, failed: 0 });
  });

  it('never lists a day inside the grace period', async () => {
    const recent = key('2026-12-17', 3);
    const { storage, deleted } = fakeStorage([recent]);

    await runSweepOrphanPhotos(fakePool([]), storage, NOW);

    expect(deleted).toEqual([]);
    const prefixes = (storage.listKeys as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(prefixes.every((p: string) => !p.includes('2026-12-17'))).toBe(true);
  });

  it('deletes nothing when it cannot ask the database', async () => {
    const { storage, deleted } = fakeStorage([key(day, 4)]);
    const log = vi.fn();

    const [result] = await runSweepOrphanPhotos(
      fakePool([], { lookupFails: true }),
      storage,
      NOW,
      log,
    );

    expect(deleted).toEqual([]);
    expect(result?.deleted).toBe(0);
    expect(log).toHaveBeenCalledWith(
      'ALERT: orphan photo sweep failed for company',
      expect.objectContaining({ companyId: COMPANY }),
    );
  });

  it('counts an object storage would not delete as failed, for the next run', async () => {
    const stubborn = key(day, 5);
    const { storage } = fakeStorage([stubborn], [stubborn]);

    const [result] = await runSweepOrphanPhotos(fakePool([]), storage, NOW);

    expect(result).toMatchObject({ listed: 1, deleted: 0, failed: 1 });
  });
});
