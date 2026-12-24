"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, apiFetch } from "../../../lib/api";
import { Button, Card } from "../../../components/ui/primitives";
import { ThemeToggle } from "../../../components/console/ThemeToggle";
import { RevealToggle } from "../../../components/ui/Form";
import { AppReleasesPanel } from "./AppReleasesPanel";

/**
 * The developer console's screen.
 *
 * DELIBERATELY PLAIN, and not because it was rushed. This is the one surface in the
 * product with no tenant boundary behind it — every row on it belongs to somebody else's
 * company — and the two things it has to do are make that legible and make the three
 * destructive controls hard to hit by accident. Dashboard polish would be spent on an
 * audience of one.
 *
 * IT HOLDS NO SECRET. `secret` is the URL segment the visitor already typed, passed down
 * so the client can address the API; the server component above is what decided it was
 * right. Everything that authorises anything is in the httpOnly cookie the login sets,
 * which this code cannot read.
 */

interface Company {
  id: string;
  name: string;
  companyCode: string;
  status: "active" | "inactive" | "deleted";
  timezone: string;
  createdAt: string;
  ownerName: string | null;
  ownerEmail: string | null;
  employeeCount: number;
  pendingCount: number;
}

interface ActivityPoint {
  day: string;
  checkIns: number;
  checkOuts: number;
  companies: number;
}

interface AuditEntry {
  id: string;
  companyName: string;
  actorName: string | null;
  actorRole: string | null;
  action: string;
  entity: string;
  ip: string | null;
  at: string;
}

export function ConsoleClient({ secret }: { secret: string }) {
  const base = `/ctrl/${secret}`;
  const [state, setState] = useState<"checking" | "locked" | "open">("checking");

  /*
   * A live session survives a reload — the cookie is still there — so the console asks
   * before showing the sign-in form. Otherwise refreshing the page during an
   * investigation means finding the phone and typing a code again.
   */
  useEffect(() => {
    apiFetch(`${base}/session`)
      .then(() => setState("open"))
      .catch(() => setState("locked"));
  }, [base]);

  if (state === "checking") {
    return (
      <main className="mx-auto flex min-h-dvh max-w-md items-center justify-center p-6">
        {/*
         * Present during the session check too, so the corner does not pop a control
         * into existence a moment after the page paints. This branch is what the server
         * renders — `state` starts as "checking" — so it is also the only theme control
         * in the SSR output.
         */}
        <ConsoleTheme fixed />
        <p className="text-body text-ink3">Checking…</p>
      </main>
    );
  }

  return state === "open" ? (
    <Dashboard base={base} onSignedOut={() => setState("locked")} />
  ) : (
    <SignIn base={base} onSignedIn={() => setState("open")} />
  );
}

/**
 * THE APPEARANCE CONTROL — placed twice, because the two screens have different shapes.
 *
 * The page already HONOURED the theme before this existed: it inherits the root layout's
 * pre-paint script and every token on it has a dark value. What it had no way to do was
 * CHANGE it, because this is the one screen in the product with no AppShell, no rail and
 * no More sheet — so somebody working here at night had to go and find a tenant console
 * to turn the lights down.
 *
 * It is the shared `ThemeToggle`, not a copy. The markup differs per placement; the
 * localStorage key and the `system` media-query listener are the parts that must never
 * drift, and there is still exactly one of those.
 */
export function ConsoleTheme({ fixed = false }: { fixed?: boolean }) {
  // `print:hidden` for the same reason the console chrome is: a printed company list
  // should not carry a light/dark/system switch across the top of it.
  if (!fixed) {
    return (
      <div className="print:hidden">
        <ThemeToggle compact />
      </div>
    );
  }

  /*
   * Fixed only on the SIGN-IN screen, which is a centred card with no header to put a
   * control in. The dashboard has one, and a fixed element there would land on top of
   * the Sign out button.
   */
  return (
    <div className="fixed right-4 top-4 z-40 print:hidden">
      <ThemeToggle compact />
    </div>
  );
}

// ---------------------------------------------------------------------------

function SignIn({ base, onSignedIn }: { base: string; onSignedIn: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`${base}/login`, {
        method: "POST",
        body: { username, password, code },
      });
      onSignedIn();
    } catch (err) {
      /*
       * The API's message is shown as-is, and it says the same thing for a wrong
       * username, a wrong password and a wrong code. Improving it here — "check your
       * code" — would undo the anti-enumeration the route was written for.
       */
      setError(err instanceof ApiError ? err.message : "Could not sign in.");
      setCode("");
    }
    setBusy(false);
  };

  return (
    <main className="mx-auto flex min-h-dvh max-w-md items-center justify-center p-6">
      <ConsoleTheme fixed />
      <Card title="Console" className="w-full">
        {/* Plain labelled inputs rather than the shared `Field`, which is a read-only
            label/value pair for record screens and takes no children. */}
        <form onSubmit={submit} className="space-y-4">
          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">Username</span>
            <input
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="h-11 w-full border border-line bg-raised px-3 text-body text-ink"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">Password</span>
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-11 w-full border border-line bg-raised px-3 pr-16 text-body text-ink"
              />
              <RevealToggle
                shown={showPassword}
                onToggle={() => setShowPassword((v) => !v)}
              />
            </div>
          </label>

          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">
              Authenticator code
            </span>
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              className="tnum h-11 w-full border border-line bg-raised px-3 text-body tracking-[0.3em] text-ink"
            />
          </label>

          {error && (
            <p role="alert" className="text-label text-absent">
              {error}
            </p>
          )}

          <Button
            type="submit"
            className="w-full"
            disabled={busy || !username || !password || code.length < 6}
          >
            {busy ? "Checking…" : "Sign in"}
          </Button>
        </form>
      </Card>
    </main>
  );
}


/**
 * §10.4 — the monitoring panel.
 *
 * WHY IT IS BEHIND A BUTTON rather than always on the page. The console's default view
 * answers "who is using this product"; this answers "is it still working". They are read
 * at different moments and by a person in a different mood — one is a Monday morning
 * question and the other is a two-in-the-morning one — and stacking eight more panels on
 * a page somebody opens to check a signup would bury the tenant table this console exists
 * for. One button, one whole screen.
 *
 * NOTHING HERE NAMES A TENANT, which is the same promise the rest of the console makes.
 * The job rows carry counts, the error counter carries route patterns, the database
 * section carries sizes.
 */

interface Monitoring {
  readAt: string;
  service: {
    database: boolean;
    redis: "unused" | "up" | "down";
    instances: number;
    outboxDepth: number;
    failed: number;
    lastSyncAt: string | null;
    consecutiveFailures: number;
    lastError: string | null;
  };
  process: {
    uptimeSeconds: number;
    startedAt: string;
    nodeVersion: string;
    environment: string;
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
  };
  database: { sizeBytes: number | null; connections: number | null };
  jobs: {
    job: string;
    startedAt: string;
    finishedAt: string | null;
    ok: boolean | null;
    durationMs: number | null;
    detail: Record<string, number | string> | null;
    error: string | null;
    lastFailureAt: string | null;
    lastFailureError: string | null;
    okRuns7d: number;
    failedRuns7d: number;
  }[];
  errors: {
    since: string;
    total: number;
    lastAt: string | null;
    lastRoute: string | null;
    byRoute: { route: string; count: number }[];
    otherRoutes: number;
  } | null;
  configured: { alerts: boolean; push: boolean; redis: boolean };
}

/** 1.4 GB, 812 MB — never a raw byte count, which nobody can read at a glance. */
function bytes(value: number | null): string {
  if (value === null) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = value;
  let unit = 0;
  while (n >= 1024 && unit < units.length - 1) {
    n /= 1024;
    unit += 1;
  }
  return `${n < 10 && unit > 0 ? n.toFixed(1) : Math.round(n)} ${units[unit]}`;
}

/** "3d 4h", "18m" — the coarsest unit that still says something. */
function since(iso: string | null): string {
  if (!iso) return "never";
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m ago`;
  return `${Math.floor(seconds / 86_400)}d ${Math.floor((seconds % 86_400) / 3600)}h ago`;
}

function duration(seconds: number): string {
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  return `${Math.floor(seconds / 86_400)}d ${Math.floor((seconds % 86_400) / 3600)}h`;
}

/**
 * One fact, and whether it is a problem.
 *
 * `tone` is passed rather than inferred from the value, because "0" is excellent for a
 * failed-punch count and alarming for an instance count. Only the caller knows which.
 */
function Stat({
  label,
  value,
  tone = "plain",
  hint,
}: {
  label: string;
  value: string;
  tone?: "plain" | "good" | "warn" | "bad";
  /*
   * `| undefined` explicitly, because `exactOptionalPropertyTypes` is on: `hint?: string`
   * means the prop may be ABSENT, not that it may be passed as undefined. Every caller
   * here computes it from a condition, so undefined is exactly what they pass.
   */
  hint?: string | undefined;
}) {
  const colour =
    tone === "good" ? "text-present" : tone === "warn" ? "text-warn" : tone === "bad" ? "text-absent" : "text-ink";
  return (
    <div className="rounded-ctl border border-line/60 bg-raised p-3">
      <span className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">{label}</span>
      <span className={`tnum mt-1 block text-body font-semibold ${colour}`}>{value}</span>
      {hint && <span className="mt-0.5 block text-label text-ink3">{hint}</span>}
    </div>
  );
}

function MonitoringPanel({ base, onSignedOut }: { base: string; onSignedOut: () => void }) {
  const [data, setData] = useState<Monitoring | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await apiFetch<Monitoring>(`${base}/monitoring`));
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onSignedOut();
      setError(err instanceof Error ? err.message : "Could not read monitoring.");
    }
  }, [base, onSignedOut]);

  /*
   * POLLED, unlike everything else on this console.
   *
   * The tenant table is a thing you read; this is a thing you WATCH — somebody opens it
   * during an incident and leaves it open. Twenty seconds is frequent enough to see a
   * restart or a draining outbox and slow enough that it is three requests a minute.
   */
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 20_000);
    return () => clearInterval(timer);
  }, [load]);

  if (error) {
    return (
      <p role="alert" className="rounded-card border border-absent/40 bg-surface p-3 text-body text-absent">
        {error}
      </p>
    );
  }
  if (!data) return <p className="text-body text-ink3">Reading…</p>;

  const { service, process: proc, database, jobs, errors, configured } = data;

  /*
   * THE THREE THINGS THAT MEAN SOMETHING IS WRONG RIGHT NOW, hoisted to the top so the
   * panel answers its own question before anybody scrolls. A page of green numbers with
   * one red one four screens down has failed at the only job it has.
   */
  const problems: string[] = [];
  if (!service.database) problems.push("The database is unreachable.");
  if (service.redis === "down") problems.push("Redis is configured but not responding.");
  if (service.failed > 0) problems.push(`${service.failed} punches could not be delivered.`);
  if (service.outboxDepth > 500) problems.push(`The outbox is ${service.outboxDepth} deep.`);
  if (service.consecutiveFailures >= 5)
    problems.push(`Sync has failed ${service.consecutiveFailures} times in a row.`);
  const staleJobs = jobs.filter((j) => j.ok === false);
  if (staleJobs.length > 0)
    problems.push(`${staleJobs.length} scheduled job${staleJobs.length === 1 ? "" : "s"} last failed.`);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-label text-ink3">
          Read {since(data.readAt)} · refreshes every 20 seconds
        </p>
        <button type="button" onClick={() => void load()} className="btn btn-ghost btn-sm">
          Refresh now
        </button>
      </div>

      {problems.length > 0 ? (
        <section
          role="alert"
          className="rounded-card border border-absent/50 bg-absent-soft/12 p-4"
        >
          <h2 className="font-display text-body font-bold uppercase tracking-[0.06em] text-absent">
            Needs attention
          </h2>
          <ul className="mt-2 space-y-1 text-body text-ink">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </section>
      ) : (
        <p className="rounded-card border border-present/40 bg-present-soft/12 p-3 text-body text-ink">
          Everything is responding and nothing is backing up.
        </p>
      )}

      <Card title="Service">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Stat
            label="Database"
            value={service.database ? "Reachable" : "Unreachable"}
            tone={service.database ? "good" : "bad"}
          />
          <Stat
            label="Redis"
            value={
              service.redis === "unused" ? "Not used" : service.redis === "up" ? "Up" : "Down"
            }
            tone={service.redis === "down" ? "bad" : service.redis === "up" ? "good" : "plain"}
            hint={service.redis === "unused" ? "Single instance — nothing to share" : undefined}
          />
          <Stat label="API instances" value={String(service.instances)} />
          <Stat
            label="Outbox depth"
            value={String(service.outboxDepth)}
            tone={service.outboxDepth > 500 ? "warn" : "plain"}
            hint="Punches waiting to reach PostgreSQL"
          />
          <Stat
            label="Undeliverable"
            value={String(service.failed)}
            tone={service.failed > 0 ? "bad" : "plain"}
            hint="Punches the server refused on replay"
          />
          <Stat
            label="Last sync"
            value={since(service.lastSyncAt)}
            tone={service.consecutiveFailures >= 5 ? "bad" : "plain"}
            hint={
              service.consecutiveFailures > 0
                ? `${service.consecutiveFailures} consecutive failures`
                : undefined
            }
          />
        </div>
        {service.lastError && (
          <p className="mt-3 rounded-ctl border border-line bg-raised p-2 font-mono text-label text-ink2">
            Last sync error: {service.lastError}
          </p>
        )}
      </Card>

      <Card title="Scheduled jobs" meta={`${jobs.length}`}>
        {jobs.length === 0 ? (
          /*
           * An empty list is ambiguous and says so. It means either the table has just
           * arrived with its migration, or nothing has run since — and on a box that has
           * been up for a day the second is the alarming one.
           */
          <p className="text-body text-ink3">
            No runs recorded yet. Expected on a freshly migrated or freshly started server;
            if this box has been up for more than a day, the scheduler is not running.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-body">
              <thead className="bg-raised text-left text-label uppercase tracking-[0.04em] text-ink3">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">Job</th>
                  <th scope="col" className="px-3 py-2 font-medium">Last run</th>
                  <th scope="col" className="px-3 py-2 font-medium">Outcome</th>
                  <th scope="col" className="px-3 py-2 font-medium">Took</th>
                  <th scope="col" className="px-3 py-2 font-medium">7 days</th>
                  <th scope="col" className="px-3 py-2 font-medium">Did</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {jobs.map((job) => (
                  <tr key={job.job}>
                    <td className="px-3 py-2 font-mono text-mono text-ink">{job.job}</td>
                    <td className="tnum whitespace-nowrap px-3 py-2 text-ink2">
                      {since(job.startedAt)}
                    </td>
                    <td className="px-3 py-2">
                      {job.ok === true ? (
                        <span className="text-present">Succeeded</span>
                      ) : job.ok === false ? (
                        <span className="text-absent" title={job.error ?? undefined}>
                          Failed
                        </span>
                      ) : (
                        /* finished_at NULL — running now, or a process that died mid-run. */
                        <span className="text-warn">Running / never returned</span>
                      )}
                      {job.lastFailureAt && job.ok !== false && (
                        <span className="block text-label text-ink3">
                          last failed {since(job.lastFailureAt)}
                        </span>
                      )}
                    </td>
                    <td className="tnum whitespace-nowrap px-3 py-2 text-ink2">
                      {job.durationMs === null ? "—" : `${(job.durationMs / 1000).toFixed(1)}s`}
                    </td>
                    <td className="tnum whitespace-nowrap px-3 py-2 text-ink2">
                      {job.okRuns7d} ok
                      {job.failedRuns7d > 0 && (
                        <span className="text-absent"> · {job.failedRuns7d} failed</span>
                      )}
                    </td>
                    <td className="px-3 py-2 font-mono text-label text-ink3">
                      {job.detail
                        ? Object.entries(job.detail)
                            .map(([key, value]) => `${key} ${value}`)
                            .join(", ")
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {jobs.some((j) => j.error) && (
          <ul className="mt-3 space-y-1">
            {jobs
              .filter((j) => j.error)
              .map((j) => (
                <li
                  key={j.job}
                  className="rounded-ctl border border-absent/40 bg-surface p-2 font-mono text-label text-absent"
                >
                  {j.job}: {j.error}
                </li>
              ))}
          </ul>
        )}
      </Card>

      {/* The prop is omitted rather than passed as undefined — see Stat's `hint` above. */}
      <Card title="Errors" {...(errors ? { meta: String(errors.total) } : {})}>
        {!errors ? (
          <p className="text-body text-ink3">Not being counted on this deployment.</p>
        ) : errors.total === 0 ? (
          <p className="text-body text-ink3">
            No 5xx since this process started ({since(errors.since)}).
          </p>
        ) : (
          <>
            <p className="text-body text-ink2">
              <span className="tnum font-semibold text-ink">{errors.total}</span> server errors
              since {since(errors.since)}
              {errors.lastAt && <> · last {since(errors.lastAt)}</>}
            </p>
            <ul className="mt-3 space-y-1">
              {errors.byRoute.map((row) => (
                <li key={row.route} className="flex justify-between gap-4 text-body">
                  <span className="truncate font-mono text-mono text-ink2">{row.route}</span>
                  <span className="tnum shrink-0 text-ink">{row.count}</span>
                </li>
              ))}
              {errors.otherRoutes > 0 && (
                <li className="text-label text-ink3">
                  and {errors.otherRoutes} on other routes, counted but not listed
                </li>
              )}
            </ul>
          </>
        )}
        {/*
          COUNTED SINCE BOOT, said plainly. A panel reporting "0 errors" an hour after a
          crash loop restarted the process would be worse than one reporting nothing.
        */}
        <p className="mt-3 text-label text-ink3">
          Counted in memory, so this resets when the API restarts. The full record, with
          stack traces, is in the journal on the server.
        </p>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Process">
          <div className="grid gap-3 sm:grid-cols-2">
            <Stat label="Uptime" value={duration(proc.uptimeSeconds)} hint={`up since ${since(proc.startedAt)}`} />
            <Stat label="Environment" value={proc.environment} />
            <Stat label="Node" value={proc.nodeVersion} />
            <Stat label="Memory (RSS)" value={bytes(proc.rssBytes)} hint={`heap ${bytes(proc.heapUsedBytes)} of ${bytes(proc.heapTotalBytes)}`} />
          </div>
        </Card>

        <Card title="Database & configuration">
          <div className="grid gap-3 sm:grid-cols-2">
            <Stat label="Size" value={bytes(database.sizeBytes)} hint="On disk, this database" />
            <Stat
              label="Connections"
              value={database.connections === null ? "—" : String(database.connections)}
            />
          </div>
          {/*
            THE SILENT ONES. Each of these is absent rather than broken when unset — an
            alert webhook that goes nowhere, push that never sends — and there is no way to
            notice from outside. This is the one screen somebody would think to look at.
          */}
          <ul className="mt-3 space-y-1 text-body">
            {[
              ["Error alerts", configured.alerts, "ALERT_WEBHOOK_URL — 5xx go nowhere without it"],
              ["Push notifications", configured.push, "VAPID keys"],
              ["Redis", configured.redis, "Only needed for more than one API instance"],
            ].map(([label, on, hint]) => (
              <li key={String(label)} className="flex items-baseline justify-between gap-3">
                <span className="text-ink2">
                  {String(label)}
                  <span className="block text-label text-ink3">{String(hint)}</span>
                </span>
                <span className={on ? "shrink-0 text-present" : "shrink-0 text-warn"}>
                  {on ? "On" : "Off"}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}

interface CompanyDetail {
  company: Company & {
    /** Present on the detail response only — the list has no use for the finer breakdown. */
    hasLogo: boolean;
    inactiveCount: number;
    removedCount: number;
  };
  rules: {
    weekOffDays: number[];
    workdayStart: string;
    halfDayAfter: string;
    absentAfter: string;
    minFullDayMinutes: number;
    minHalfDayMinutes: number;
    geofence: {
      label: string | null;
      lat: number | null;
      lng: number | null;
      radiusM: number;
      strict: boolean;
    };
    requireFacePunch: boolean;
    empIdPrefix: string;
    empIdStart: number;
    empIdNext: number;
    defaultPfPercent: string;
    defaultAllowance: string;
    paidLeavePerMonth: number;
    autoAbsentHour: number;
    nightCutoff: string;
    overtimeAfterMinutes: number;
    overtimeCapMinutes: number;
    overtimeNeedsApproval: boolean;
    checkoutReminderMinutes: number;
    updatedAt: string;
  } | null;
  employees: {
    id: string;
    name: string;
    email: string;
    employeeCode: string | null;
    role: string;
    status: string;
    createdAt: string;
  }[];
}

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** 8h 00m — the unit the setting is written in, not the integer it is stored as. */
function hoursMinutes(minutes: number): string {
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** A label and its value, on one line, for a panel that is entirely label-value pairs. */
function Fact({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  /* `| undefined` explicitly — `exactOptionalPropertyTypes` is on, and every caller here
     computes the hint from a condition. See the same note on Stat. */
  hint?: string | undefined;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line/50 py-1.5 last:border-0">
      <span className="shrink-0 text-label text-ink3">{label}</span>
      <span className="text-right text-body text-ink">
        {value}
        {hint && <span className="block text-label text-ink3">{hint}</span>}
      </span>
    </div>
  );
}

/**
 * §10.5 — one company, in the three parts a support question arrives in.
 *
 * WHY THIS SCREEN EXISTS. The tenant table could say a company had four staff and nothing
 * else, so every real question — "everyone here shows as a half day", "nobody can check
 * in" — was answered by opening psql against production. That is worse access than a
 * screen and worse audited than one.
 *
 * WHAT IT STILL CANNOT SHOW, and this is the line rather than an omission: nobody's
 * attendance, nobody's punches, nobody's pay. The console's database role has no grant on
 * any of those tables, so a careless query here returns 42501 rather than rows (0002).
 * What was added in 0027 is company CONFIGURATION and the employee code — settings the
 * owner typed, and an identifier the company prints on its own ID cards.
 */
function CompanyDetailPanel({
  base,
  company,
  onBack,
  onSignedOut,
}: {
  base: string;
  company: Company;
  onBack: () => void;
  onSignedOut: () => void;
}) {
  const [data, setData] = useState<CompanyDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const result = await apiFetch<CompanyDetail>(`${base}/companies/${company.id}`);
        if (!cancelled) setData(result);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return onSignedOut();
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not read it.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [base, company.id, onSignedOut]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-brand-ink">{company.name}</h2>
          <p className="mt-0.5 font-mono text-label text-ink3">
            {company.companyCode} · {company.timezone}
          </p>
        </div>
        <button type="button" onClick={onBack} className="btn btn-secondary btn-sm">
          All companies
        </button>
      </div>

      {error && (
        <p role="alert" className="rounded-card border border-absent/40 bg-surface p-3 text-body text-absent">
          {error}
        </p>
      )}

      {!data ? (
        <p className="text-body text-ink3">Reading…</p>
      ) : (
        <>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Company">
              <Fact label="Name" value={data.company.name} />
              <Fact label="Code" value={data.company.companyCode} />
              <Fact label="Status" value={data.company.status} />
              <Fact label="Timezone" value={data.company.timezone} />
              <Fact label="Registered" value={data.company.createdAt.slice(0, 10)} />
              <Fact label="Owner" value={data.company.ownerName ?? "—"} hint={data.company.ownerEmail ?? undefined} />
              <Fact label="Logo" value={data.company.hasLogo ? "Uploaded" : "None"} />
              <Fact
                label="Roster"
                value={`${data.company.employeeCount} approved`}
                hint={[
                  data.company.pendingCount > 0 ? `${data.company.pendingCount} pending` : null,
                  data.company.inactiveCount > 0 ? `${data.company.inactiveCount} inactive` : null,
                  data.company.removedCount > 0 ? `${data.company.removedCount} removed` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              />
            </Card>

            <Card title="Rules">
              {!data.rules ? (
                /*
                 * NOT AN EMPTY STATE — A BROKEN ONE, and it is worth being loud about.
                 * Provisioning writes this row at signup, so its absence means the signup
                 * half-completed and every screen in that company's console is currently
                 * failing with RULES_MISSING.
                 */
                <p className="rounded-ctl border border-absent/40 bg-absent-soft/12 p-3 text-body text-ink">
                  This company has no attendance_rules row. Provisioning writes one at
                  signup, so this company&apos;s console is failing with RULES_MISSING on
                  every screen.
                </p>
              ) : (
                <>
                  <Fact
                    label="Week off"
                    value={
                      data.rules.weekOffDays.length === 0
                        ? "None"
                        : data.rules.weekOffDays.map((d) => WEEKDAY[d] ?? d).join(", ")
                    }
                  />
                  <Fact label="Workday starts" value={data.rules.workdayStart} />
                  <Fact label="Half day after" value={data.rules.halfDayAfter} />
                  <Fact label="Absent after" value={data.rules.absentAfter} />
                  <Fact label="Full day" value={hoursMinutes(data.rules.minFullDayMinutes)} />
                  <Fact label="Half day" value={hoursMinutes(data.rules.minHalfDayMinutes)} />
                  <Fact
                    label="Attendance check"
                    value={data.rules.requireFacePunch ? "Face + location" : "Location only"}
                  />
                  <Fact
                    label="Geofence"
                    value={
                      data.rules.geofence.lat === null
                        ? "Not set"
                        : `${data.rules.geofence.radiusM} m${data.rules.geofence.strict ? ", strict" : ""}`
                    }
                    hint={
                      data.rules.geofence.lat === null
                        ? "Nobody is fenced — every punch is accepted"
                        : `${data.rules.geofence.label ?? "unlabelled"} · ${data.rules.geofence.lat.toFixed(5)}, ${data.rules.geofence.lng?.toFixed(5)}`
                    }
                  />
                  <Fact label="Night cut-off" value={data.rules.nightCutoff} />
                  <Fact
                    label="Overtime after"
                    value={hoursMinutes(data.rules.overtimeAfterMinutes)}
                    hint={`capped at ${hoursMinutes(data.rules.overtimeCapMinutes)}${
                      data.rules.overtimeNeedsApproval ? " · needs approval" : " · automatic"
                    }`}
                  />
                  <Fact
                    label="Check-out reminder"
                    value={
                      data.rules.checkoutReminderMinutes === 0
                        ? "Off"
                        : `${data.rules.checkoutReminderMinutes} min after a full day`
                    }
                  />
                  <Fact label="Paid leave" value={`${data.rules.paidLeavePerMonth} days / month`} />
                  <Fact
                    label="Employee IDs"
                    value={`${data.rules.empIdPrefix}${data.rules.empIdStart}`}
                    hint={`next ${data.rules.empIdPrefix}${data.rules.empIdNext}`}
                  />
                  {/*
                    DEFAULTS, and the word is doing work. These are what a NEW HIRE starts
                    on — company policy the owner typed once. What any individual is
                    actually paid lives in `compensation`, which this console's role cannot
                    read at all.
                  */}
                  <Fact
                    label="Pay defaults"
                    value={`PF ${data.rules.defaultPfPercent}%`}
                    hint={`allowance ${data.rules.defaultAllowance} · for new hires only`}
                  />
                  <Fact label="Rules updated" value={data.rules.updatedAt.slice(0, 10)} />
                </>
              )}
            </Card>
          </div>

          <Card title="Employees" meta={String(data.employees.length)}>
            {data.employees.length === 0 ? (
              <p className="text-body text-ink3">Nobody on the roster yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[40rem] text-body">
                  <thead className="bg-raised text-left text-label uppercase tracking-[0.04em] text-ink3">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-medium">Code</th>
                      <th scope="col" className="px-3 py-2 font-medium">Name</th>
                      <th scope="col" className="px-3 py-2 font-medium">Email</th>
                      <th scope="col" className="px-3 py-2 font-medium">Role</th>
                      <th scope="col" className="px-3 py-2 font-medium">Status</th>
                      <th scope="col" className="px-3 py-2 font-medium">Joined</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {data.employees.map((person) => (
                      <tr key={person.id}>
                        <td className="px-3 py-2 font-mono text-mono text-ink3">
                          {person.employeeCode ?? "—"}
                        </td>
                        <td className="px-3 py-2 text-ink">{person.name}</td>
                        <td className="px-3 py-2 text-ink2">{person.email}</td>
                        <td className="px-3 py-2 text-ink2">{person.role}</td>
                        <td className="px-3 py-2">
                          <span
                            className={
                              person.status === "approved"
                                ? "text-present"
                                : person.status === "pending"
                                  ? "text-warn"
                                  : "text-ink3"
                            }
                          >
                            {person.status}
                          </span>
                        </td>
                        <td className="tnum px-3 py-2 text-ink2">
                          {person.createdAt.slice(0, 10)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {/*
              SAID ON THE SCREEN, not just in a migration. Somebody looking at a roster is
              one thought away from wondering where the attendance is, and the honest answer
              is that this console cannot reach it — by design rather than by omission.
            */}
            <p className="mt-3 text-label text-ink3">
              Roster only. Attendance, punches and pay are not readable from this console —
              the database role has no grant on those tables. Punches flagged as
              suspicious are listed separately, under Suspicious punches.
            </p>
          </Card>
        </>
      )}
    </div>
  );
}
// ---------------------------------------------------------------------------
// Suspicious punches
// ---------------------------------------------------------------------------

interface SuspiciousCompany {
  id: string;
  name: string;
  companyCode: string;
  status: string;
  suspiciousPunches: number;
  employees: number;
  devices: number;
  lastDate: string;
}

interface SuspiciousDetail {
  days: number;
  company: { id: string; name: string; companyCode: string; status: string; timezone: string };
  total: number;
  employees: {
    id: string;
    name: string;
    email: string;
    employeeCode: string | null;
    role: string;
    status: string;
    suspiciousPunches: number;
    days: number;
    devices: number;
    lastDate: string;
    sharedWith: string[];
  }[];
  incidents: {
    workDate: string;
    device: string;
    people: { userId: string; name: string; employeeCode: string | null; punches: number }[];
  }[];
}

/** The windows on offer. Short enough to be this week, long enough to show a habit. */
const SUSPICIOUS_WINDOWS = [7, 30, 90] as const;

/**
 * §10.6 — punches flagged because one phone recorded attendance for several accounts.
 *
 * TWO LEVELS, and they are the two questions in order. First: WHICH COMPANIES, and how
 * many — a table with one row per company that has any. Then, on a company's name: WHO,
 * how often, and with whom.
 *
 * A FLAG IS NOT A FINDING, and the screen says so rather than leaving it to be assumed.
 * Two people sharing a handset produce exactly these rows. What this is for is spotting
 * the company where it happens every morning across a dozen people, which is a
 * conversation to have with that owner — who has already been told, by a notification
 * of their own, every time one of these was raised.
 *
 * WHAT IT CANNOT SHOW: the time of day of any punch, or where it was. Those columns are
 * not in this console's grant (0032), so the request for them fails rather than
 * returning less.
 */
function SuspiciousPanel({ base, onSignedOut }: { base: string; onSignedOut: () => void }) {
  const [days, setDays] = useState<number>(30);
  const [companies, setCompanies] = useState<SuspiciousCompany[] | null>(null);
  /** The company whose employees are open, or null for the list. */
  const [selected, setSelected] = useState<SuspiciousCompany | null>(null);
  const [detail, setDetail] = useState<SuspiciousDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCompanies(null);
    void (async () => {
      try {
        const result = await apiFetch<{ companies: SuspiciousCompany[] }>(
          `${base}/suspicious?days=${days}`,
        );
        if (!cancelled) {
          setCompanies(result.companies);
          setError(null);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return onSignedOut();
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not read it.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [base, days, onSignedOut]);

  const selectedId = selected?.id ?? null;
  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetail(null);
    void (async () => {
      try {
        const result = await apiFetch<SuspiciousDetail>(
          `${base}/suspicious/${selectedId}?days=${days}`,
        );
        if (!cancelled) {
          setDetail(result);
          setError(null);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return onSignedOut();
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not read it.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [base, selectedId, days, onSignedOut]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-brand-ink">
            {selected ? selected.name : "Suspicious punches"}
          </h2>
          <p className="mt-0.5 max-w-2xl text-label text-ink3">
            {selected
              ? `${selected.companyCode} · flagged in the last ${days} days`
              : "Punches from a phone that also recorded attendance for a different " +
                "account on the same day. A flag, not a finding — two people sharing a " +
                "handset look the same."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* `aria-pressed` on each: three mutually exclusive toggles, and a screen
              reader should say which window the numbers below belong to. */}
          {SUSPICIOUS_WINDOWS.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={days === option}
              onClick={() => setDays(option)}
              className={`btn btn-sm ${days === option ? "btn-primary" : "btn-ghost"}`}
            >
              {option} days
            </button>
          ))}
          {selected && (
            <button
              type="button"
              onClick={() => setSelected(null)}
              className="btn btn-secondary btn-sm"
            >
              All companies
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-card border border-absent/40 bg-surface p-3 text-body text-absent">
          {error}
        </p>
      )}

      {!selected ? (
        <Card title="Companies" {...(companies ? { meta: String(companies.length) } : {})}>
          {!companies ? (
            <p className="text-body text-ink3">Reading…</p>
          ) : companies.length === 0 ? (
            <p className="text-body text-ink3">
              Nothing has been flagged in the last {days} days.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] text-body">
                <thead>
                  <tr className="border-b border-line text-left text-label uppercase tracking-wide text-ink3">
                    <th scope="col" className="py-2 pr-3 font-medium">Company</th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">Suspicious punches</th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">Employees</th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">Phones</th>
                    <th scope="col" className="py-2 font-medium">Last flagged</th>
                  </tr>
                </thead>
                <tbody>
                  {companies.map((company) => (
                    <tr key={company.id} className="border-b border-line/60 last:border-0">
                      <td className="py-3 pr-3">
                        {/* The name is the control, as on the tenant table — a button
                            rather than a link because the console has one URL. */}
                        <button
                          type="button"
                          onClick={() => setSelected(company)}
                          className="block text-left font-medium text-brand-ink underline-offset-2 hover:underline"
                        >
                          {company.name}
                        </button>
                        <span className="tnum block font-mono text-label text-ink3">
                          {company.companyCode}
                          {company.status !== "active" ? ` · ${company.status}` : ""}
                        </span>
                      </td>
                      <td className="tnum py-3 pr-3 text-right font-semibold text-absent">
                        {company.suspiciousPunches}
                      </td>
                      <td className="tnum py-3 pr-3 text-right text-ink2">{company.employees}</td>
                      <td className="tnum py-3 pr-3 text-right text-ink2">{company.devices}</td>
                      <td className="tnum py-3 text-ink3">{company.lastDate}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : !detail ? (
        <p className="text-body text-ink3">Reading…</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat
              label="Suspicious punches"
              value={String(detail.total)}
              tone={detail.total > 0 ? "bad" : "good"}
            />
            <Stat label="Employees" value={String(detail.employees.length)} />
            <Stat
              label="Incidents"
              value={String(detail.incidents.length)}
              hint="one phone on one day"
            />
          </div>

          <Card title="Employees" meta={String(detail.employees.length)}>
            {detail.employees.length === 0 ? (
              <p className="text-body text-ink3">
                Nobody in this company was flagged in the last {days} days.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[52rem] text-body">
                  <thead className="bg-raised text-left text-label uppercase tracking-[0.04em] text-ink3">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-medium">Code</th>
                      <th scope="col" className="px-3 py-2 font-medium">Name</th>
                      <th scope="col" className="px-3 py-2 font-medium">Email</th>
                      <th scope="col" className="px-3 py-2 font-medium">Status</th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">Punches</th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">Days</th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">Phones</th>
                      <th scope="col" className="px-3 py-2 font-medium">Last flagged</th>
                      <th scope="col" className="px-3 py-2 font-medium">Shared a phone with</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {detail.employees.map((person) => (
                      <tr key={person.id}>
                        <td className="px-3 py-2 font-mono text-mono text-ink3">
                          {person.employeeCode ?? "—"}
                        </td>
                        <td className="px-3 py-2 text-ink">
                          {person.name}
                          {person.role === "owner" && (
                            <span className="ml-2 text-label text-ink3">owner</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-ink2">{person.email}</td>
                        <td className="px-3 py-2">
                          <span className={person.status === "approved" ? "text-present" : "text-ink3"}>
                            {person.status}
                          </span>
                        </td>
                        <td className="tnum px-3 py-2 text-right font-semibold text-absent">
                          {person.suspiciousPunches}
                        </td>
                        <td className="tnum px-3 py-2 text-right text-ink2">{person.days}</td>
                        <td className="tnum px-3 py-2 text-right text-ink2">{person.devices}</td>
                        <td className="tnum px-3 py-2 text-ink3">{person.lastDate}</td>
                        <td className="px-3 py-2 text-ink2">
                          {person.sharedWith.length > 0 ? person.sharedWith.join(", ") : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title="By day and phone" meta={String(detail.incidents.length)}>
            {detail.incidents.length === 0 ? (
              <p className="text-body text-ink3">Nothing to list.</p>
            ) : (
              <ul className="divide-y divide-line/60">
                {detail.incidents.map((incident) => (
                  <li
                    key={`${incident.workDate}:${incident.device}`}
                    className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-2"
                  >
                    <span className="tnum shrink-0 text-body text-ink">{incident.workDate}</span>
                    <span className="shrink-0 font-mono text-label text-ink3">
                      phone {incident.device}
                    </span>
                    <span className="text-body text-ink2">
                      {incident.people
                        .map(
                          (person) =>
                            `${person.name}${person.employeeCode ? ` (${person.employeeCode})` : ""}`,
                        )
                        .join(" · ")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {/*
              SAID ON THE SCREEN, like the note under the roster. Somebody reading a list
              of names and days is one thought away from asking what time and where, and
              the honest answer is that this console cannot say.
            */}
            <p className="mt-3 text-label text-ink3">
              Who and which day only. The time of each punch, its location and its
              photograph are not readable from this console — the company&apos;s owner
              sees those, and was notified when each of these was flagged.
            </p>
          </Card>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function Dashboard({ base, onSignedOut }: { base: string; onSignedOut: () => void }) {
  const [companies, setCompanies] = useState<Company[] | null>(null);
  const [activity, setActivity] = useState<ActivityPoint[] | null>(null);
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Company | null>(null);
  /**
   * WHICH OF THE TWO QUESTIONS THIS CONSOLE ANSWERS is on screen.
   *
   * "tenants" is who is using the product; "monitoring" is whether it is still working.
   * Different moments, different moods — one is a Monday morning question and the other is
   * a two-in-the-morning one — so they are a switch rather than two more panels stacked on
   * a page somebody opened to check a signup.
   */
  const [view, setView] = useState<"tenants" | "monitoring" | "suspicious" | "releases">("tenants");
  /** The company whose detail is open, or null for the list. */
  const [selected, setSelected] = useState<Company | null>(null);
  /**
   * How many punches are flagged across every company, for the number on the button.
   *
   * Read on its own and allowed to fail quietly, rather than added to the three reads in
   * `load`: those are all-or-nothing, and a report that could not be counted must not
   * blank the tenant table somebody opened the console to look at. Null draws no number.
   */
  const [flagged, setFlagged] = useState<number | null>(null);

  useEffect(() => {
    apiFetch<{ total: number }>(`${base}/suspicious`)
      .then((result) => setFlagged(result.total))
      .catch(() => setFlagged(null));
  }, [base, view]);

  const load = useCallback(async () => {
    try {
      const [c, a, l] = await Promise.all([
        apiFetch<{ companies: Company[] }>(`${base}/companies`),
        apiFetch<{ series: ActivityPoint[] }>(`${base}/activity?days=30`),
        apiFetch<{ entries: AuditEntry[] }>(`${base}/audit?limit=50`),
      ]);
      setCompanies(c.companies);
      setActivity(a.series);
      setAudit(l.entries);
      setError(null);
    } catch (err) {
      // A 401 here is the 30-minute idle expiry arriving mid-read, which is not an
      // error to report — it is the sign-in form.
      if (err instanceof ApiError && err.status === 401) return onSignedOut();
      setError(err instanceof ApiError ? err.message : "Could not load.");
    }
  }, [base, onSignedOut]);

  useEffect(() => {
    void load();
  }, [load]);

  const setStatus = async (company: Company, status: "active" | "inactive") => {
    try {
      await apiFetch(`${base}/companies/${company.id}/status`, {
        method: "POST",
        body: { status },
      });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not change the status.");
    }
  };

  const signOut = async () => {
    await apiFetch(`${base}/logout`, { method: "POST" }).catch(() => {});
    onSignedOut();
  };

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-4 pt-[30px] lg:p-8 lg:pt-[30px]">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-lg font-semibold text-brand-ink">Developer console</h1>
          {/*
           * SAID OUT LOUD, on the screen, every time. This console reads across every
           * tenant in the system, and the privacy policy has to describe that honestly —
           * so the person using it should be looking at the same sentence.
           */}
          <p className="mt-0.5 text-label text-ink3">
            Every company on this deployment. No attendance, punches or pay — the
            database role cannot read them. The one exception is the suspicious-punch
            report: who was flagged and on which day, never the time or the place.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {/*
            THE SAME RULE AS THE MONITORING BUTTON BELOW IT: the label says where the
            button GOES. From the report it reads "Companies", so the way back is the
            control that brought you here.

            The count is on the button because nobody opens a report to find out whether
            it is empty. A number here is the whole reason to press it; no number means
            nothing has been flagged in the last thirty days.
          */}
          <button
            type="button"
            aria-pressed={view === "suspicious"}
            onClick={() => {
              setSelected(null);
              setView(view === "suspicious" ? "tenants" : "suspicious");
            }}
            className="btn btn-secondary btn-sm"
          >
            {view === "suspicious" ? "Companies" : "Suspicious punches"}
            {view !== "suspicious" && flagged !== null && flagged > 0 && (
              <span className="tnum ml-2 rounded-pill bg-absent-soft/20 px-1.5 text-label font-semibold text-absent">
                {flagged}
              </span>
            )}
          </button>
          {/*
            ONE BUTTON, AND IT SAYS WHERE IT GOES rather than what it is. "Monitoring" from
            the tenant view, "Companies" from the monitoring one — a toggle labelled with
            its own current state is the control everybody presses twice.

            `aria-pressed` because it is a toggle rather than a link: a screen reader
            should say it is a switch and which way it is set.
          */}
          <button
            type="button"
            aria-pressed={view === "monitoring"}
            onClick={() => {
              // Clears the selection too: without this, coming back from Monitoring would
              // land on whichever company happened to be open before, which reads as the
              // button having done something else.
              setSelected(null);
              setView(view === "monitoring" ? "tenants" : "monitoring");
            }}
            className="btn btn-secondary btn-sm"
          >
            {view === "monitoring" ? "Companies" : "Monitoring"}
          </button>
          {/* The Vision app's builds and "Update now" — same toggle rule as the two above. */}
          <button
            type="button"
            aria-pressed={view === "releases"}
            onClick={() => {
              setSelected(null);
              setView(view === "releases" ? "tenants" : "releases");
            }}
            className="btn btn-secondary btn-sm"
          >
            {view === "releases" ? "Companies" : "App releases"}
          </button>
          <ConsoleTheme />
          <button type="button" onClick={() => void signOut()} className="btn btn-ghost btn-sm">
            Sign out
          </button>
        </div>
      </header>

      {error && (
        <p role="alert" className="rounded-card border border-absent/40 bg-surface p-3 text-body text-absent">
          {error}
        </p>
      )}

      {view === "monitoring" ? (
        <MonitoringPanel base={base} onSignedOut={onSignedOut} />
      ) : view === "suspicious" ? (
        <SuspiciousPanel base={base} onSignedOut={onSignedOut} />
      ) : view === "releases" ? (
        <AppReleasesPanel base={base} onSignedOut={onSignedOut} />
      ) : selected ? (
        <CompanyDetailPanel
          base={base}
          company={selected}
          onBack={() => setSelected(null)}
          onSignedOut={onSignedOut}
        />
      ) : (
        <>
      <ActivityGraph series={activity} />

      {/* `exactOptionalPropertyTypes` is on, so the prop is omitted rather than passed
          as undefined while the list is still loading. */}
      <Card title="Companies" {...(companies ? { meta: String(companies.length) } : {})}>
        {!companies ? (
          <p className="text-body text-ink3">Loading…</p>
        ) : companies.length === 0 ? (
          <p className="text-body text-ink3">No companies have registered yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[46rem] text-body">
              <thead>
                <tr className="border-b border-line text-left text-label uppercase tracking-wide text-ink3">
                  <th className="py-2 pr-3 font-medium">Company</th>
                  <th className="py-2 pr-3 font-medium">Owner</th>
                  <th className="py-2 pr-3 text-right font-medium">Staff</th>
                  <th className="py-2 pr-3 font-medium">Registered</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {companies.map((company) => (
                  <tr key={company.id} className="border-b border-line/60 last:border-0">
                    <td className="py-3 pr-3">
                      {/*
                        THE NAME IS THE LINK, not the whole row. Two of this row's cells
                        are destructive controls, and a row-wide click target puts "open
                        the details" and "delete this company" a few pixels apart. A button
                        rather than an anchor because nothing navigates — the console has
                        one URL, and it must stay the secret one.
                      */}
                      <button
                        type="button"
                        onClick={() => setSelected(company)}
                        className="block text-left font-medium text-brand-ink underline-offset-2 hover:underline"
                      >
                        {company.name}
                      </button>
                      <span className="tnum block font-mono text-label text-ink3">
                        {company.companyCode} · {company.timezone}
                      </span>
                    </td>
                    <td className="py-3 pr-3">
                      <span className="block text-ink2">{company.ownerName ?? "—"}</span>
                      <span className="block text-label text-ink3">{company.ownerEmail ?? "—"}</span>
                    </td>
                    <td className="tnum py-3 pr-3 text-right text-ink2">
                      {company.employeeCount}
                      {company.pendingCount > 0 && (
                        <span className="text-label text-ink3"> +{company.pendingCount}</span>
                      )}
                    </td>
                    <td className="tnum py-3 pr-3 text-ink3">
                      {company.createdAt.slice(0, 10)}
                    </td>
                    <td className="py-3 pr-3">
                      <StatusDot status={company.status} />
                    </td>
                    <td className="py-3">
                      <div className="flex justify-end gap-2">
                        {company.status === "deleted" ? (
                          <span className="text-label text-ink3">deleted</span>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                void setStatus(
                                  company,
                                  company.status === "active" ? "inactive" : "active",
                                )
                              }
                              className="btn btn-ghost btn-sm"
                            >
                              {company.status === "active" ? "Deactivate" : "Activate"}
                            </button>
                            {/*
                              `btn-danger`, not a ghost tinted with `text-absent`. The
                              ghost draws its label with `background-clip: text` over a
                              transparent colour, so a colour utility does not tint it —
                              it replaces the thing rendering it, leaving flat words with
                              no pill at all. Deleting a whole company was the least
                              button-like control on the row.
                            */}
                            <button
                              type="button"
                              onClick={() => setPendingDelete(company)}
                              className="btn btn-danger btn-sm"
                            >
                              Delete
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <AuditList entries={audit} />
        </>
      )}

      {pendingDelete && (
        <DeleteDialog
          base={base}
          company={pendingDelete}
          onClose={() => setPendingDelete(null)}
          onDone={() => {
            setPendingDelete(null);
            void load();
          }}
        />
      )}
    </main>
  );
}

function StatusDot({ status }: { status: Company["status"] }) {
  /*
   * Deleted is GREY, not a third shade of red. Inactive is a state somebody should look
   * at; deleted is a state somebody already decided. Two near-identical reds side by side
   * would read as one alarming category rather than as two different things.
   */
  const tone =
    status === "active" ? "bg-present" : status === "inactive" ? "bg-absent" : "bg-ink3";
  return (
    <span className="inline-flex items-center gap-2">
      <span className={`h-2 w-2 rounded-pill ${tone}`} aria-hidden="true" />
      <span className="text-ink2">{status}</span>
    </span>
  );
}

/**
 * Check-ins and check-outs per day, across every tenant.
 *
 * A BAR PAIR RATHER THAN A CHART LIBRARY. Thirty days of two numbers does not need one,
 * and the console is the one screen where an extra 40KB of JavaScript buys nothing —
 * there is one person looking at it and they want to know whether the line is flat.
 *
 * Scaled to the tallest day in the window, so an idle week does not render as thirty
 * invisible bars.
 */
function ActivityGraph({ series }: { series: ActivityPoint[] | null }) {
  if (!series) return <Card title="Activity">Loading…</Card>;

  if (series.length === 0) {
    return (
      <Card title="Activity">
        <p className="text-body text-ink3">
          Nothing recorded yet. The rollup runs hourly — a brand new deployment has no
          graph until it has first run.
        </p>
      </Card>
    );
  }

  const peak = Math.max(1, ...series.map((point) => Math.max(point.checkIns, point.checkOuts)));
  const totalIn = series.reduce((sum, point) => sum + point.checkIns, 0);
  const totalOut = series.reduce((sum, point) => sum + point.checkOuts, 0);

  return (
    <Card title="Activity" meta={`${series.length}d`}>
      <div className="mb-3 flex gap-6 text-label text-ink3">
        <span>
          <span className="mr-1 inline-block h-2 w-2 rounded-[2px] bg-present" aria-hidden="true" />
          {totalIn} check-ins
        </span>
        <span>
          <span className="mr-1 inline-block h-2 w-2 rounded-[2px] bg-absent" aria-hidden="true" />
          {totalOut} check-outs
        </span>
      </div>

      <div className="flex h-32 items-end gap-[3px] overflow-x-auto">
        {series.map((point) => (
          <div
            key={point.day}
            className="flex h-full min-w-[6px] flex-1 items-end gap-[2px]"
            // The only place the exact numbers appear. A visible axis for thirty days
            // would take more room than the bars.
            title={`${point.day} — ${point.checkIns} in, ${point.checkOuts} out, ${point.companies} companies`}
          >
            <span
              className="w-1/2 rounded-t-[2px] bg-present"
              style={{ height: `${(point.checkIns / peak) * 100}%` }}
            />
            {/* Green in, red out — the spec's own 🟩/🟥, and the palette's canonical
                pair rather than the near-identical `leave` red beside it. */}
            <span
              className="w-1/2 rounded-t-[2px] bg-absent"
              style={{ height: `${(point.checkOuts / peak) * 100}%` }}
            />
          </div>
        ))}
      </div>

      <p className="mt-2 tnum font-mono text-label text-ink3">
        {series[0]?.day} → {series[series.length - 1]?.day}
      </p>
    </Card>
  );
}

/**
 * Who did what, across every tenant.
 *
 * NO `before`/`after` COLUMN, and there could not be one: the console's database role
 * has no grant on those two columns, so the API cannot return them however this
 * component is written. Compensation entries are filtered out at the policy layer too.
 * See migration 0022 for which of the two catches which mistake.
 */
function AuditList({ entries }: { entries: AuditEntry[] | null }) {
  if (!entries) return <Card title="Recent changes">Loading…</Card>;

  return (
    <Card title="Recent changes" meta={`${entries.length}`}>
      {entries.length === 0 ? (
        <p className="text-body text-ink3">Nothing recorded yet.</p>
      ) : (
        <ol className="divide-y divide-line/60">
          {entries.map((entry) => (
            <li key={entry.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2">
              <span className="tnum shrink-0 font-mono text-label text-ink3">
                {entry.at.slice(0, 16).replace("T", " ")}
              </span>
              <span className="font-mono text-label text-brand-ink">{entry.action}</span>
              <span className="text-body text-ink2">{entry.companyName}</span>
              <span className="text-label text-ink3">
                {entry.actorName ?? "—"}
                {entry.actorRole ? ` (${entry.actorRole})` : ""}
                {entry.ip ? ` · ${entry.ip}` : ""}
              </span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

/**
 * Deleting a company — the one control here that is not trivially reversible.
 *
 * TYPING THE NAME, not ticking a box. A checkbox is a reflex; retyping "Sharma Textiles"
 * is not, and this button sits in a table row next to two that are safe. The server
 * checks it again — this dialog is the part that makes somebody read the row, and the
 * route is the part that enforces it.
 *
 * The dialog says what a delete actually does, because "delete" reads as "erase" and it
 * is not: nothing is dropped, and a company can be brought back by hand.
 */
function DeleteDialog({
  base,
  company,
  onClose,
  onDone,
}: {
  base: string;
  company: Company;
  onClose: () => void;
  onDone: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const matches = typed.trim().toLowerCase() === company.name.trim().toLowerCase();

  const confirm = async () => {
    setBusy(true);
    try {
      await apiFetch(`${base}/companies/${company.id}`, {
        method: "DELETE",
        body: { confirmName: typed },
      });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not delete.");
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Delete ${company.name}`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div className="w-full max-w-md rounded-card border border-line bg-surface p-5">
        <h2 className="font-display text-body font-semibold text-brand-ink">Delete {company.name}?</h2>

        <p className="mt-2 text-body text-ink2">
          Everyone at this company is signed out at their next request and cannot sign in
          again.
        </p>
        <p className="mt-2 text-label text-ink3">
          Nothing is erased. Attendance, payroll and the audit trail stay in the database —
          the company is marked deleted, and only a database change can bring it back.
        </p>

        <label className="mt-4 block">
          <span className="mb-1 block text-label font-medium text-ink2">
            Type <span className="font-mono text-ink">{company.name}</span> to confirm
          </span>
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="h-11 w-full border border-line bg-raised px-3 text-body text-ink"
          />
        </label>

        {error && (
          <p role="alert" className="mt-2 text-label text-absent">
            {error}
          </p>
        )}

        <div className="mt-4 flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <button
            type="button"
            onClick={() => void confirm()}
            disabled={busy || !matches}
            className="btn btn-danger flex-1"
          >
            {busy ? "Deleting…" : "Delete"}
          </button>
        </div>
      </div>
    </div>
  );
}
