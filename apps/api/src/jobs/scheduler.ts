import cron, { type ScheduledTask } from 'node-cron';
import type { Pool } from 'pg';

import { runActivityRollup } from './activityRollup.job.js';
import { runMarkAbsent } from './markAbsent.job.js';
import { runPurgePhotos } from './purgePhotos.job.js';
import { previousPeriod, runPayrollSnapshot } from './payrollSnapshot.job.js';
import { purgeOtpChallenges } from '../services/otp.service.js';
import { loadRules, type RulesCache } from '../services/rules.service.js';
import type { Storage } from '../services/storage.service.js';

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
  log: (message: string, meta?: Record<string, unknown>) => void;
}

export interface Scheduler {
  stop(): void;
  /** Exposed so tests and an operator can run a job on demand. */
  runNow(
    job: 'markAbsent' | 'purgePhotos' | 'payrollSnapshot' | 'cleanOtp' | 'activityRollup',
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
} as const;

export function startScheduler(deps: SchedulerDeps): Scheduler {
  const { pool, rulesCache, storage, log } = deps;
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
  } as const;

  const tasks: ScheduledTask[] = [];

  for (const [name, expression] of Object.entries(SCHEDULES)) {
    const run = jobs[name as keyof typeof jobs];
    tasks.push(
      cron.schedule(expression, () => {
        // Each job owns its own failure. One throwing must not stop the others, and
        // an unhandled rejection inside a cron tick would take the process down.
        void run().catch((err: unknown) =>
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
  void jobs.markAbsent().catch((err: unknown) =>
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
      return jobs[job]();
    },
  };
}
