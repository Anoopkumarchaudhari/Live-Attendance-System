import type { Pool } from 'pg';

/**
 * Writing down that a scheduled job ran, and how it went.
 *
 * WHY THIS EXISTS. The scheduler catches a throwing job so that one failure cannot take
 * the other five down with it. That is right, and it is also precisely what makes the
 * failure invisible: the error is logged and swallowed, and the log is journald on a box
 * nobody opens. A markAbsent that has been failing for a week looks exactly like a quiet
 * week — until payroll runs against a month with no absences in it.
 *
 * THE RECORD IS BEST-EFFORT AND MUST NEVER BE THE REASON A JOB FAILS. Every write here is
 * wrapped: a database that cannot take the bookkeeping is a database the job itself is
 * about to fail against, and reporting THAT failure instead of the real one would bury the
 * only useful line in the journal. So a broken recorder costs visibility and nothing else.
 */

/** How long a run stays on record. */
const RETENTION_DAYS = 30;

/**
 * How often the pruning statement is worth issuing, as a fraction of runs.
 *
 * The quarter-hourly sweep alone writes ~35,000 rows a year and an operational log that
 * grows for ever is the same disk-filling problem `purgePhotos` exists to prevent. But a
 * DELETE on every single run is a write nobody needs 96 times a day, so it is thrown for
 * roughly one run in fifty — which over any real deployment prunes many times a day and
 * costs nothing on the runs in between.
 *
 * Deliberately NOT a separate cron entry: a cleanup job that can itself stop running,
 * silently, is the exact failure this whole table exists to make visible.
 */
const PRUNE_EVERY = 50;

export interface JobRuns {
  /**
   * Records one run around `work`, and returns whatever `work` returned.
   *
   * The result of `work` is passed through untouched and its exception is re-thrown, so
   * wrapping a job cannot change what the scheduler sees. `detail` turns the job's own
   * return value into the counts worth keeping — see the note on the column in 0026 about
   * why only counts may be written.
   */
  record<T>(job: string, work: () => Promise<T>, detail?: (result: T) => unknown): Promise<T>;
}

export function createJobRuns(
  pool: Pool,
  log: (message: string, meta?: Record<string, unknown>) => void = () => {},
): JobRuns {
  /**
   * Counted rather than timed, so the pruning cadence follows how much is being WRITTEN
   * rather than how long the process has been up. A deployment whose jobs are all daily
   * prunes far less often than one running the quarter-hourly sweep, which is right: they
   * are accumulating rows at different rates.
   */
  let sinceLastPrune = 0;

  const prune = async (): Promise<void> => {
    sinceLastPrune += 1;
    if (sinceLastPrune < PRUNE_EVERY) return;
    sinceLastPrune = 0;
    await pool
      .query(`DELETE FROM job_runs WHERE started_at < now() - make_interval(days => $1)`, [
        RETENTION_DAYS,
      ])
      .catch(() => {});
  };

  return {
    async record(job, work, detail) {
      const startedAt = Date.now();

      /*
       * The row is opened BEFORE the work and closed after, rather than written once at
       * the end. It costs a second statement and it buys the one state an end-of-run
       * insert cannot express: a job that started and never came back. A process killed
       * mid-payroll-snapshot leaves `finished_at IS NULL` here, which the console reads as
       * "still running, or died" — an end-of-run write would leave no trace at all and the
       * job would look like it had simply not been due.
       */
      const { rows } = await pool
        .query<{ id: string }>(
          `INSERT INTO job_runs (job, started_at) VALUES ($1, to_timestamp($2 / 1000.0))
           RETURNING id`,
          [job, startedAt],
        )
        .catch((err: unknown) => {
          log('job run could not be recorded', { job, error: String((err as Error).message) });
          return { rows: [] as { id: string }[] };
        });

      const id = rows[0]?.id ?? null;

      const close = async (ok: boolean, payload: unknown, error: string | null): Promise<void> => {
        if (id === null) return;
        await pool
          .query(
            `UPDATE job_runs
                SET finished_at = now(), ok = $2, duration_ms = $3, detail = $4::jsonb,
                    error = $5
              WHERE id = $1`,
            [
              id,
              ok,
              Date.now() - startedAt,
              payload === undefined ? null : JSON.stringify(payload),
              error,
            ],
          )
          .catch(() => {});
        await prune();
      };

      try {
        const result = await work();
        await close(true, detail ? detail(result) : undefined, null);
        return result;
      } catch (err) {
        /*
         * The MESSAGE, not the stack — see the column comment in 0026. Truncated because
         * a driver error can carry a whole failing statement, and this is rendered in a
         * table cell rather than read as a log.
         */
        const message = String((err as Error)?.message ?? err).slice(0, 500);
        await close(false, undefined, message);
        throw err;
      }
    },
  };
}
