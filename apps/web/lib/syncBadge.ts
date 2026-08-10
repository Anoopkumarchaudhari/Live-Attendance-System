/**
 * Whether the collapsed Settings row has to wear the sync state, and what it says.
 *
 * WHY THIS IS A FUNCTION IN lib/ AND NOT A CONDITION IN THE JSX. Folding sync away behind
 * Settings is only defensible because of this rule: the boring answer hides, the one that
 * costs somebody their punches does not. That makes it the load-bearing half of the
 * decision, and a regression in it is SILENT — the rail looks completely normal with a
 * missing dot, and nobody finds out until a day of attendance never reached the server.
 *
 * Out here it is covered by tests/syncBadge.test.ts. There is no DOM test setup in this
 * app, so a rule left inside a component is a rule nothing can check.
 */

export type SyncState = 'synced' | 'pending' | 'error';

export interface SyncBadge {
  /** The dot's fill token. A `-soft` value: it is a 6px graphic, never text. */
  tone: 'bg-leave-soft' | 'bg-absent-soft';
  /** What a screen reader hears. A dot on its own announces nothing. */
  label: string;
}

export function syncBadge(
  status: { state: SyncState; outboxDepth: number } | null,
  { showSync, open }: { showSync: boolean; open: boolean },
): SyncBadge | null {
  // Nothing to report yet — the first poll has not landed. Better no dot than a dot
  // whose meaning is "unknown", which nobody can act on.
  if (!showSync || status === null) return null;

  // The boring answer. This is the state the fold exists to get off the screen.
  if (status.state === 'synced') return null;

  /*
   * Open, the pill itself is two rows away. Two indicators for one fact is how a person
   * learns to trust neither — and the pill is the better of the two, since it carries the
   * count and the retry button.
   */
  if (open) return null;

  return status.state === 'error'
    ? { tone: 'bg-leave-soft', label: 'Sync error' }
    : { tone: 'bg-absent-soft', label: `${status.outboxDepth} pending` };
}
