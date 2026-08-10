import { describe, expect, it } from 'vitest';
import { syncBadge } from '../lib/syncBadge';

/**
 * The rail folds sync status behind Settings. These tests are the reason that is allowed
 * to be true: they pin the one case where hiding it would cost somebody their attendance.
 */
describe('syncBadge', () => {
  it('shows nothing when sync is clean — the whole point of folding it away', () => {
    expect(
      syncBadge({ state: 'synced', outboxDepth: 0 }, { showSync: true, open: false }),
    ).toBeNull();
  });

  it('SURFACES A BACKLOG while the panel is shut, with the count', () => {
    expect(
      syncBadge({ state: 'pending', outboxDepth: 3 }, { showSync: true, open: false }),
    ).toEqual({ tone: 'bg-absent-soft', label: '3 pending' });
  });

  it('SURFACES AN ERROR while the panel is shut', () => {
    expect(
      syncBadge({ state: 'error', outboxDepth: 7 }, { showSync: true, open: false }),
    ).toEqual({ tone: 'bg-leave-soft', label: 'Sync error' });
  });

  it('defers to the pill once the panel is open, rather than saying it twice', () => {
    for (const state of ['pending', 'error'] as const) {
      expect(syncBadge({ state, outboxDepth: 2 }, { showSync: true, open: true })).toBeNull();
    }
  });

  it('stays silent for a console that has no sync at all', () => {
    // A pending employee has nothing to sync, so the pill is not rendered either — a dot
    // pointing at a panel with no sync row in it would be pointing at nothing.
    expect(
      syncBadge({ state: 'error', outboxDepth: 4 }, { showSync: false, open: false }),
    ).toBeNull();
  });

  it('stays silent before the first poll lands', () => {
    // Not "unknown, assume trouble": a dot on every fresh page load would be noise, and
    // the state arrives within a second.
    expect(syncBadge(null, { showSync: true, open: false })).toBeNull();
  });

  it('reports a zero-depth backlog rather than dropping it', () => {
    // `pending` with a depth of 0 means the count and the state disagree — the state is
    // the thing that was actually asserted, so it wins. Silence here would hide a real
    // stall behind an off-by-one in the depth.
    expect(
      syncBadge({ state: 'pending', outboxDepth: 0 }, { showSync: true, open: false }),
    ).toEqual({ tone: 'bg-absent-soft', label: '0 pending' });
  });
});
