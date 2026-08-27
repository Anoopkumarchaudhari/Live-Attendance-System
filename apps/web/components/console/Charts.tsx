'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

/**
 * §8.3 — the two dashboard charts.
 *
 * COLOURS COME FROM THE §4 TOKENS, not from Recharts defaults and not from hexes
 * typed here. Tailwind cannot see into Recharts' `fill` prop, so the values are read
 * from CSS custom properties defined alongside the tokens — one source of truth, and
 * a token change moves the charts with it.
 *
 * Every series also carries a LETTER in its tooltip label. The attendance mix leans
 * on red and green, which roughly 8% of men cannot distinguish, and a stacked bar
 * with no other cue is unreadable to them.
 */

const MIX_SERIES = [
  { key: 'present', label: 'Present (P)', varName: '--chart-present' },
  { key: 'absent', label: 'Absent (A)', varName: '--chart-absent' },
  { key: 'leave', label: 'Leave (L)', varName: '--chart-leave' },
  { key: 'halfDay', label: 'Half day (H)', varName: '--chart-halfday' },
] as const;

const PAYROLL_SERIES = [
  { key: 'salary', label: 'Salary', varName: '--chart-salary' },
  { key: 'pf', label: 'PF', varName: '--chart-pf' },
  { key: 'allowance', label: 'Allowance', varName: '--chart-allowance' },
] as const;

/**
 * Reads a token at render time so the chart cannot drift from the design system.
 *
 * `getComputedStyle` rather than a hard-coded map because Recharts takes `fill` as an
 * SVG PRESENTATION ATTRIBUTE, and `var(--x)` does not resolve in one — the value has to
 * be a literal colour by the time it reaches the element. That is also why the tokens
 * these read are plain hexes rather than the channel triples the rest of the palette
 * uses.
 */
function token(name: string): string {
  if (typeof window === 'undefined') return '#94A3B8';
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#94A3B8';
}

/** Everything either chart paints with, so one read serves a whole render. */
const CHROME = ['--chart-grid', '--chart-axis', '--chart-seam'] as const;

const MIX_TOKENS = [...MIX_SERIES.map((s) => s.varName), ...CHROME] as const;
const PAYROLL_TOKENS = [...PAYROLL_SERIES.map((s) => s.varName), ...CHROME] as const;

/**
 * THE COLOURS, RE-READ WHEN THE THEME CHANGES.
 *
 * This is a bug fix rather than a refinement. `token()` runs during render, and the
 * theme is switched by writing `data-theme` onto <html> — which React knows nothing
 * about. So a chart mounted in light mode kept its light palette after somebody hit the
 * theme toggle, and went on painting a near-white grid and mid-tone bars on a near-black
 * card until something unrelated happened to re-render it. Navigating away and back
 * fixed it, which is exactly the shape of bug nobody reports and everybody sees.
 *
 * A MutationObserver on that one attribute is the whole subscription. It covers the
 * SYSTEM setting too: following the OS is implemented by the toggle re-applying the
 * attribute when the media query changes, so there is nothing separate to listen to.
 *
 * The effect reads once on mount as well, because the first client render can happen
 * before the pre-paint theme script's attribute is visible to it — the initial state
 * would then be a light palette that no mutation ever arrives to correct.
 */
function useChartTokens(names: readonly string[]): Record<string, string> {
  const read = useCallback(
    () => Object.fromEntries(names.map((name) => [name, token(name)])),
    [names],
  );

  const [tokens, setTokens] = useState<Record<string, string>>(read);

  useEffect(() => {
    const sync = () => setTokens(read());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, [read]);

  return tokens;
}

/**
 * The axis and grid styling both charts share.
 *
 * `SEAM` is the hairline drawn around every stacked segment in the card's own colour,
 * and it is the structural half of telling four stacked series apart: two segments that
 * touch are separated by a visible line whatever colours they happen to be. The palette's
 * measured lightness gaps are the other half — this one keeps working for a reader who
 * cannot separate the two reds at all, which no choice of two reds can.
 */
function axisProps(tokens: Record<string, string>) {
  return {
    tick: { fontSize: 11, fill: tokens['--chart-axis'] },
    stroke: tokens['--chart-grid'],
  } as const;
}

interface MixPoint {
  date: string;
  present: number;
  halfDay: number;
  absent: number;
  leave: number;
  headcount: number;
  topAffectedDepartments: { name: string; absent: number }[];
}

export function AttendanceMixChart({ data }: { data: MixPoint[] }) {
  const tokens = useChartTokens(MIX_TOKENS);

  if (data.length === 0) {
    return <p className="mt-4 text-body text-ink3">No attendance recorded in this period.</p>;
  }

  return (
    <div className="mt-4 h-72">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 8, left: 0 }}>
          <CartesianGrid
            strokeDasharray="3 3"
            vertical={false}
            stroke={tokens['--chart-grid']}
          />
          <XAxis dataKey="date" {...axisProps(tokens)} />
          <YAxis allowDecimals={false} {...axisProps(tokens)} />
          <Tooltip
            content={<MixTooltip />}
            // The hover band behind the tooltip. Recharts fills it near-black by
            // default, which on a dark card is a hole punched through the chart.
            cursor={{ fill: tokens['--chart-grid'], fillOpacity: 0.35 }}
          />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          {MIX_SERIES.map((series) => (
            <Bar
              key={series.key}
              dataKey={series.key}
              name={series.label}
              stackId="mix"
              fill={tokens[series.varName]}
              stroke={tokens['--chart-seam']}
              strokeWidth={1}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * §8.3: "Tooltip must be detailed: date, each count with % of headcount, total, 2–3
 * most-affected departments."
 */
function MixTooltip({ active, payload, label }: {
  active?: boolean;
  payload?: { payload: MixPoint }[];
  label?: string;
}) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;

  const total = point.present + point.halfDay + point.absent + point.leave;
  const percent = (n: number) =>
    point.headcount > 0 ? `${Math.round((n / point.headcount) * 100)}%` : '—';

  return (
    <div className="rounded-ctl border border-line bg-surface p-3 text-label shadow-lg">
      <p className="font-semibold text-ink">{label}</p>
      <dl className="mt-2 space-y-1">
        {[
          ['Present', point.present],
          ['Half day', point.halfDay],
          ['Absent', point.absent],
          ['Leave', point.leave],
        ].map(([name, value]) => (
          <div key={String(name)} className="flex justify-between gap-6">
            <dt className="text-ink3">{name}</dt>
            <dd className="text-ink">
              {value} <span className="text-ink3">({percent(Number(value))})</span>
            </dd>
          </div>
        ))}
        <div className="flex justify-between gap-6 border-t border-line pt-1">
          <dt className="text-ink3">Total recorded</dt>
          <dd className="font-medium text-ink">
            {total} of {point.headcount}
          </dd>
        </div>
      </dl>

      {point.topAffectedDepartments.length > 0 && (
        <div className="mt-2 border-t border-line pt-2">
          <p className="text-ink3">Most absences</p>
          <ul className="mt-1 space-y-0.5">
            {point.topAffectedDepartments.map((dept) => (
              <li key={dept.name} className="flex justify-between gap-6">
                <span className="text-ink2">{dept.name}</span>
                <span className="text-ink">{dept.absent}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

interface PayrollPoint {
  period: string;
  salary: string;
  pf: string;
  allowance: string;
  netPayable: string;
  employeeCount: number;
  changePercent: number | null;
}

export function PayrollCompositionChart({ data }: { data: PayrollPoint[] }) {
  const tokens = useChartTokens(PAYROLL_TOKENS);

  if (data.length === 0) {
    return (
      <p className="mt-4 text-body text-ink3">
        No frozen payroll yet. A month is snapshotted on the 1st of the following month.
      </p>
    );
  }

  const numeric = data.map((point) => ({
    ...point,
    salaryValue: Number(point.salary),
    pfValue: Number(point.pf),
    allowanceValue: Number(point.allowance),
  }));

  return (
    <div className="mt-4 h-72">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={numeric} margin={{ top: 8, right: 8, bottom: 8, left: 0 }}>
          <CartesianGrid
            strokeDasharray="3 3"
            vertical={false}
            stroke={tokens['--chart-grid']}
          />
          <XAxis dataKey="period" {...axisProps(tokens)} />
          <YAxis {...axisProps(tokens)} />
          <Tooltip
            content={<PayrollTooltip />}
            cursor={{ fill: tokens['--chart-grid'], fillOpacity: 0.35 }}
          />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          {PAYROLL_SERIES.map((series) => (
            <Bar
              key={series.key}
              dataKey={`${series.key}Value`}
              name={series.label}
              stackId="payroll"
              fill={tokens[series.varName]}
              stroke={tokens['--chart-seam']}
              strokeWidth={1}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * §8.3: "Tooltip: period, each component in ₹, net payable, employee count, signed %
 * change vs previous period."
 */
function PayrollTooltip({ active, payload }: { active?: boolean; payload?: { payload: PayrollPoint }[] }) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;

  const money = (value: string) =>
    new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(Number(value));

  return (
    <div className="rounded-ctl border border-line bg-surface p-3 text-label shadow-lg">
      <p className="font-semibold text-ink">{point.period}</p>
      <dl className="mt-2 space-y-1">
        <Row label="Salary" value={money(point.salary)} />
        <Row label="PF" value={money(point.pf)} />
        <Row label="Allowance" value={money(point.allowance)} />
        <div className="flex justify-between gap-6 border-t border-line pt-1">
          <dt className="text-ink3">Net payable</dt>
          <dd className="font-medium text-ink">{money(point.netPayable)}</dd>
        </div>
        <Row label="Employees" value={String(point.employeeCount)} />
        <div className="flex justify-between gap-6">
          <dt className="text-ink3">vs previous</dt>
          <dd
            className={
              point.changePercent === null
                ? 'text-ink3'
                : point.changePercent >= 0
                  ? 'text-present'
                  : 'text-leave'
            }
          >
            {/* Signed, explicitly — "5%" and "−5%" must never look alike. */}
            {point.changePercent === null
              ? '—'
              : `${point.changePercent >= 0 ? '+' : '−'}${Math.abs(point.changePercent)}%`}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-6">
      <dt className="text-ink3">{label}</dt>
      <dd className="text-ink">{value}</dd>
    </div>
  );
}
