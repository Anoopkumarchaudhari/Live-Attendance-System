import cron, { type ScheduledTask } from 'node-cron';
import type { Pool } from 'pg';

import { runActivityRollup } from './activityRollup.job.js';
import { runCloseOpenShifts } from './closeOpenShifts.job.js';
import { runMarkAbsent } from './markAbsent.job.js';
import { runPurgePhotos } from './purgePhotos.job.js';
import { runSubscriptionReminders } from './subscriptionReminders.job.js';
import { runSweepOrphanPhotos } from './sweepOrphanPhotos.job.js';
import { previousPeriod, runPayrollSnapshot } from './payrollSnapshot.job.js';
import { purgeOtpChallenges } from '../services/otp.service.js';
import { loadRules, type RulesCache } from '../services/rules.service.js';
import type { JobRuns } from '../services/jobRuns.service.js';
import type { Storage } from '../services/storage.service.js';
import type { Push } from '../services/push.service.js';

/**
 * The cron registry.
 *
 * Every job in jobs/ existed and was tested, and NONE of them ran: node-cron was a
 * dependency nobody called. The consequences were all silent —
 *
 *   markAbsent      absence is never recorded, so the dashboard's "3 absent" tile is
 *                   always 0 and payroll counts nobody as absent
 *   purgePhotos     photos accumulate forever. §11 identifies selfies as the ONLY
 *                   thing that can fill the 200 GB disk, and a full disk stops
 *                   writes dead. It is also a DPDP promise, not a preference.
 *   payrollSnapshot no month is ever frozen, so every report recomputes and a late
 *                   edit silently restates a figure already paid
 *   cleanOtp        otp_challenges grows without bound; PostgreSQL has no TTL index
 *
 * These run IN the API process, unlike the sync worker. That is deliberate and the
 * distinction matters: these are asynchronous, low-frequency, and I/O-bound on
 * PostgreSQL, whereas the sync drain is synchronous better-sqlite3 work that would
 * block the event loop. Nothing here holds the loop for more than a query.
 */

export interface SchedulerDeps {
  pool: Pool;
  rulesCache: RulesCache;
  storage: Storage;
  /** The company's own local dates are derived inside each job. */
  now?: () => Date;
  /**
   * Optional, for the two jobs that have something to TELL somebody: closeOpenShifts and
   * subscriptionReminders. Left out — as the tests leave it out — the sweep still closes
   * days and the reminders are still written to Notifications; only the buzz goes quiet,
   * which is the right way round for a courtesy.
   */
  push?: Push;
  /**
   * Where each run is written down, so a job that has been failing for a week is visible
   * somewhere other than the journal. Optional: the tests drive the jobs directly and have
   * no use for the bookkeeping, and a deployment without it still runs everything.
   */
  jobRuns?: JobRuns;
  log: (message: string, meta?: Record<string, unknown>) => void;
}

export interface Scheduler {
  stop(): void;
  /** Exposed so tests and an operator can run a job on demand. */
  runNow(
    job:
      | 'markAbsent'
      | 'closeOpenShifts'
      | 'purgePhotos'
      | 'sweepOrphanPhotos'
      | 'payrollSnapshot'
      | 'cleanOtp'
      | 'activityRollup'
      | 'subscriptionReminders',
  ): Promise<unknown>;
}

/**
 * Schedules are in UTC and deliberately staggered so two jobs never contend for the
 * pool at the same minute.
 *
 * markAbsent runs at 18:45 UTC — 00:15 IST, just after midnight for the launch
 * market, so a day is closed shortly after it ends. Each company still resolves its
 * OWN local date inside the job, so a company outside IST is handled correctly; this
 * only decides how soon after their midnight the sweep happens.
 */
const SCHEDULES = {
  markAbsent: '45 18 * * *',
  purgePhotos: '30 19 * * *',
  /** After the purge, so a photo it just deleted is not listed a second time. */
  sweepOrphanPhotos: '50 19 * * *',
  cleanOtp: '15 20 * * *',
  /** 1st of the month, freezing the month before (§5.6). */
  payrollSnapshot: '0 21 1 * *',
  /**
   * HOURLY, at seven minutes past — the only job here that is not daily.
   *
   * It feeds the developer console's activity graph, which is the one screen whose
   * whole value is being current: a chart refreshed once a day would answer "is anybody
   * using this product today" with yesterday's answer. Seven past keeps it clear of the
   * top of the hour, where everything else on a host tends to be scheduled.
   */
  activityRollup: '7 * * * *',
  /**
   * EVERY QUARTER HOUR, and the frequency is the feature.
   *
   * Both halves of this job are time-of-day rules in each company's OWN zone — "nudge
   * anybody still checked in", "close anything left open past the cut-off" — and there is
   * no single UTC moment that is 04:00 everywhere. Running often and checking each
   * company's local clock is how markAbsent handles the same problem, and the quarter
   * hour is what lets a reminder land near the minute it was asked for instead of within
   * an hour of it.
   *
   * Cheap by construction: both queries are backed by the partial indexes in 0025 and
   * match nothing at all for most of the day.
   */
  closeOpenShifts: '*/15 * * * *',
  /**
   * 03:30 UTC — nine in the morning in India, when somebody can act on it. A push about a
   * lapsing domain at midnight is one that is swiped away half asleep.
   */
  subscriptionReminders: '30 3 * * *',
} as const;

export function startScheduler(deps: SchedulerDeps): Scheduler {
  const { pool, rulesCache, storage, push, jobRuns, log } = deps;
  const now = deps.now ?? (() => new Date());

  const jobs = {
    async markAbsent() {
      const results = await runMarkAbsent(
        pool,
        now(),
        (client, companyId, timezone) => loadRules(client, rulesCache, companyId, timezone),
        log,
      );
      const inserted = results.reduce((sum, r) => sum + r.inserted, 0);
      log('markAbsent complete', { companies: results.length, inserted });
      return results;
    },

    async closeOpenShifts() {
      const results = await runCloseOpenShifts(
        pool,
        now(),
        (client, companyId, timezone) => loadRules(client, rulesCache, companyId, timezone),
        log,
        push,
      );
      const closed = results.reduce((sum, r) => sum + r.closed, 0);
      const reminded = results.reduce((sum, r) => sum + r.reminded, 0);
      /*
       * Logged only when it did something. This runs 96 times a day and is silent on
       * almost all of them; a line every quarter hour saying "closed 0" is how the one
       * that says "closed 40" stops being noticed.
       */
      if (closed > 0 || reminded > 0) {
        log('closeOpenShifts complete', { companies: results.length, closed, reminded });
      }
      return results;
    },

    async purgePhotos() {
      const results = await runPurgePhotos(pool, storage, log);
      const failed = results.reduce((sum, r) => sum + r.failed, 0);
      log('purgePhotos complete', {
        deleted: results.reduce((sum, r) => sum + r.deleted, 0),
        failed,
      });
      // §6.6: "Alert if it fails." A purge that has been quietly failing for weeks
      // is both a storage bill and a broken retention promise.
      if (failed > 0) log('ALERT: photo purge left expired objects behind', { failed });
      return results;
    },

    async sweepOrphanPhotos() {
      const results = await runSweepOrphanPhotos(pool, storage, now(), log);
      const deleted = results.reduce((sum, r) => sum + r.deleted, 0);
      const failed = results.reduce((sum, r) => sum + r.failed, 0);
      log('sweepOrphanPhotos complete', { deleted, failed });
      if (failed > 0) log('ALERT: orphan photo sweep left objects behind', { failed });
      return results;
    },

    async payrollSnapshot() {
      const result = await runPayrollSnapshot(pool, previousPeriod(now()), log);
      log('payrollSnapshot complete', {
        period: result.period,
        written: result.written,
        skipped: result.skipped,
      });
      if (result.warnings.length > 0) {
        log('payroll snapshot warnings', { count: result.warnings.length });
      }
      return result;
    },

    async cleanOtp() {
      const deleted = await purgeOtpChallenges(pool);
      log('cleanOtp complete', { deleted });
      return deleted;
    },

    async activityRollup() {
      const results = await runActivityRollup(pool, log);
      // Logged at the same level as the rest, but note this one runs 24 times a day.
      // It stays because a silent rollup is one nobody notices has stopped, and the
      // console's graph would just look like a quiet month.
      log('activityRollup complete', {
        companies: results.length,
        days: results.reduce((sum, r) => sum + r.days, 0),
      });
      return results;
    },

    async subscriptionReminders() {
      const results = await runSubscriptionReminders(pool, now(), log, push);
      log('subscriptionReminders complete', {
        companies: results.length,
        raised: results.reduce((sum, r) => sum + r.raised, 0),
      });
      return results;
    },
  } as const;

  /**
   * WHAT EACH JOB REPORTS ABOUT ITSELF, and it is counts only — see the note on
   * `job_runs.detail` in 0026 about why nothing identifying may be written there.
   *
   * A map rather than a `detail` argument threaded through every call: the jobs above
   * already return their results, and this turns each result into the two or three numbers
   * worth keeping without any of them having to know that a console exists.
   */
  const DETAIL: Partial<Record<keyof typeof jobs, (result: never) => unknown>> = {
    markAbsent: (r: { inserted: number }[]) => ({
      companies: r.length,
      inserted: r.reduce((sum, x) => sum + x.inserted, 0),
    }),
    closeOpenShifts: (r: { closed: number; reminded: number }[]) => ({
      companies: r.length,
      closed: r.reduce((sum, x) => sum + x.closed, 0),
      reminded: r.reduce((sum, x) => sum + x.reminded, 0),
    }),
    purgePhotos: (r: { deleted: number; failed: number }[]) => ({
      deleted: r.reduce((sum, x) => sum + x.deleted, 0),
      failed: r.reduce((sum, x) => sum + x.failed, 0),
    }),
    sweepOrphanPhotos: (r: { listed: number; deleted: number; failed: number }[]) => ({
      listed: r.reduce((sum, x) => sum + x.listed, 0),
      deleted: r.reduce((sum, x) => sum + x.deleted, 0),
      failed: r.reduce((sum, x) => sum + x.failed, 0),
    }),
    payrollSnapshot: (r: { period: string; written: number; skipped: number }) => ({
      period: r.period,
      written: r.written,
      skipped: r.skipped,
    }),
    cleanOtp: (deleted: number) => ({ deleted }),
    activityRollup: (r: { days: number }[]) => ({
      companies: r.length,
      days: r.reduce((sum, x) => sum + x.days, 0),
    }),
    subscriptionReminders: (r: { raised: number }[]) => ({
      companies: r.length,
      raised: r.reduce((sum, x) => sum + x.raised, 0),
    }),
  } as Partial<Record<keyof typeof jobs, (result: never) => unknown>>;

  /**
   * Every job, wrapped so its outcome is written down.
   *
   * AROUND the job rather than inside each one: a job that had to remember to report
   * itself is a job that will be added one day without doing so, and the one nobody
   * wrapped is exactly the one whose silence matters.
   */
  const runJob = (name: keyof typeof jobs): Promise<unknown> => {
    const work = jobs[name] as () => Promise<unknown>;
    if (!jobRuns) return work();
    const detail = DETAIL[name] as ((result: unknown) => unknown) | undefined;
    return jobRuns.record(name, work, detail);
  };

  const tasks: ScheduledTask[] = [];

  for (const [name, expression] of Object.entries(SCHEDULES)) {
    tasks.push(
      cron.schedule(expression, () => {
        // Each job owns its own failure. One throwing must not stop the others, and
        // an unhandled rejection inside a cron tick would take the process down.
        void runJob(name as keyof typeof jobs).catch((err: unknown) =>
          log(`ALERT: scheduled job failed`, {
            job: name,
            error: String((err as Error).message),
          }),
        );
      }),
    );
  }

  log('scheduler started', { jobs: Object.keys(SCHEDULES) });

  /**
   * ONE CATCH-UP SWEEP AT BOOT, and it is the other half of markAbsent's repair.
   *
   * The job knows how to fill a gap, but only while something is running to call it —
   * and the reason a gap exists is almost always that nothing was. A server that was
   * down at 00:15 would otherwise carry the hole all day and mend it at the NEXT
   * midnight, so the morning after an outage is exactly the morning an owner opens
   * attendance and finds it stops several days ago.
   *
   * Safe to run at any hour and on every restart. Each day it touches is guarded by
   * `NOT EXISTS attendance` and `ON CONFLICT DO NOTHING`, so a day already recorded is
   * left alone and a real punch can never be overwritten — a deploy at three in the
   * afternoon does the same nothing as a deploy at one in the morning.
   *
   * Deliberately not awaited. Boot must not wait on a sweep, and must not fail because
   * one did: an API that refuses to start because it could not mark yesterday's
   * absences has turned a reporting gap into an outage.
   */
  void runJob('markAbsent').catch((err: unknown) =>
    log('ALERT: startup catch-up failed', {
      job: 'markAbsent',
      error: String((err as Error).message),
    }),
  );

  return {
    stop() {
      for (const task of tasks) task.stop();
    },
    runNow(job) {
      // Recorded like a scheduled run: a job an operator kicked off by hand is exactly the
      // one somebody wants to see the outcome of afterwards.
      return runJob(job);
    },
  };
}
