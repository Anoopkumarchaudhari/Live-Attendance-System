/**
 * What has gone wrong since this process started.
 *
 * WHY IN MEMORY, AND WHY THAT IS ENOUGH. The webhook alerter answers "is it broken right
 * now" and the journal answers "what exactly happened"; between them sits a question
 * neither can: HOW OFTEN, and WHERE. A channel with three alerts in it does not say
 * whether the same endpoint failed three times or three different ones failed once, and
 * grepping a journal for that is not something anybody does at the moment they wonder.
 *
 * A counter answers it in one line and costs a map with a handful of keys. The honest
 * limitation is that it resets on restart, which is why every reading it produces is
 * stamped with when counting began — a screen reporting "0 errors" an hour after a crash
 * loop would be worse than one reporting nothing at all.
 *
 * Persisting it was considered and rejected: a table of 5xx counts is a second thing that
 * can fill a disk, and the durable record of a failure is the journal, which already has
 * it with the stack attached.
 */

/** Distinct route patterns held. Past this the tail is summarised rather than listed. */
const MAX_ROUTES = 20;

export interface ServerErrorSnapshot {
  /** When this process began counting — an ISO instant, so "since boot" is checkable. */
  since: string;
  total: number;
  lastAt: string | null;
  lastRoute: string | null;
  /** Busiest first. Route PATTERNS, never URLs — see the note in countServerError. */
  byRoute: { route: string; count: number }[];
  /** Errors on routes beyond MAX_ROUTES, which are counted but not named. */
  otherRoutes: number;
}

export interface Metrics {
  countServerError(route: string): void;
  serverErrors(): ServerErrorSnapshot;
}

export function createMetrics(now: () => Date = () => new Date()): Metrics {
  const since = now().toISOString();
  const byRoute = new Map<string, number>();
  let total = 0;
  let otherRoutes = 0;
  let lastAt: string | null = null;
  let lastRoute: string | null = null;

  return {
    /**
     * `route` is the route PATTERN — `/owner/attendance/:id`, never the URL with a real
     * id in it. Two reasons, and the second is the one that matters: an id would make
     * every failing record its own key and the map would grow without bound, and it would
     * put customer identifiers in a screen whose whole design is that it cannot reach
     * them.
     */
    countServerError(route) {
      total += 1;
      lastAt = now().toISOString();
      lastRoute = route;

      const seen = byRoute.get(route);
      if (seen !== undefined) {
        byRoute.set(route, seen + 1);
      } else if (byRoute.size < MAX_ROUTES) {
        byRoute.set(route, 1);
      } else {
        /*
         * The cap is a memory bound, not a sampling decision: the TOTAL still counts
         * every error, and `otherRoutes` says how many are not itemised. A map silently
         * dropping keys would make the columns disagree with the total, which is how a
         * dashboard stops being believed.
         */
        otherRoutes += 1;
      }
    },

    serverErrors() {
      return {
        since,
        total,
        lastAt,
        lastRoute,
        byRoute: [...byRoute.entries()]
          .map(([route, count]) => ({ route, count }))
          .sort((a, b) => b.count - a.count),
        otherRoutes,
      };
    },
  };
}
