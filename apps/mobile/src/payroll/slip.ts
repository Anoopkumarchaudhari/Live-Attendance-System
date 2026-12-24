import * as Print from 'expo-print';
import { amountInWords, slipFigures, type SlipSource } from '@liveattendance/shared';
import { ApiError } from '../api/errors';
import { formatMinutes, formatMoney } from '../ui/format';

/** GET /me/salary, as the slip reads it. */
export interface SlipPayload extends SlipSource {
  from: string;
  to: string;
  employee: { name: string; employeeCode: string | null; department: string | null; joiningDate: string | null };
  company: { name: string; logoUrl: string | null };
  months: (SlipSource['months'][number] & { monthlySalary: string | null })[];
  totals: SlipSource['totals'] & {
    presentDays: number;
    halfDays: number;
    absentDays: number;
    leaveDays: number;
    paidLeaveDays: number;
    weekOffDays: number;
    holidayDays: number;
    overtimeMinutes: number;
  };
}

const esc = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

const date = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${iso.slice(0, 10)}T00:00:00Z`))
    .replace(/\//g, '-');

const monthTitle = (from: string) =>
  new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${from.slice(0, 7)}-01T00:00:00Z`),
  );

/**
 * The website's salary slip (PayslipDocument.tsx), drawn as HTML for the phone's own
 * PDF printer, with the same figures from the shared slipFigures.
 */
export function slipHtml(data: SlipPayload): string {
  const f = slipFigures(data);
  const money = (amount: string | null | undefined) => esc(formatMoney(amount ?? null));
  const { employee, company, totals } = data;
  const monthly = data.months[data.months.length - 1]?.monthlySalary ?? null;
  const row = (label: string, value: string, cls = '') => `<tr class="${cls}"><td>${esc(label)}</td><td>${value}</td></tr>`;
  const fact = (label: string, value: string | null) => `<tr><th>${label}</th><td>${esc(value || '—')}</td></tr>`;
  const days: [string, number][] = [
    ['Present', totals.presentDays],
    ['Half day', totals.halfDays],
    ['Absent', totals.absentDays],
    ['Leave', totals.leaveDays],
    ['Paid leave', totals.paidLeaveDays],
    ['Week offs', totals.weekOffDays],
    ['Holidays', totals.holidayDays],
  ];
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body{font-family:sans-serif;color:#22190a;background:#fdf6e6;margin:32px;font-size:13px}
h1{font-size:20px;margin:0}.muted{color:#5c4a22}header{display:flex;gap:14px;align-items:center;border-bottom:2px solid #d4a72c;padding-bottom:12px}
header img{height:48px}table{width:100%;border-collapse:collapse}td,th{padding:5px 0;text-align:left;vertical-align:top}
td:last-child{text-align:right}.facts th{font-weight:400;color:#5c4a22;width:40%}.facts td{text-align:left}
.cols{display:flex;gap:24px}.cols>div{flex:1}h2{font-size:13px;text-transform:uppercase;letter-spacing:.05em;margin:20px 0 6px}
.head td{font-weight:700;border-bottom:1px solid #a8925a}.total td{font-weight:700;border-top:1px solid #a8925a}
.net{font-size:24px;font-weight:700;margin:4px 0}.days td{padding:2px 0}footer{margin-top:28px;text-align:center;color:#5c4a22}
</style></head><body>
<header>${company.logoUrl ? `<img src="${esc(company.logoUrl)}">` : ''}<div><h1>${esc(company.name)}</h1>
<div class="muted">Payslip for ${esc(monthTitle(data.from))}</div></div></header>
<div class="cols"><div><table class="facts">
${fact('Employee Name', employee.name)}${fact('Employee ID', employee.employeeCode)}${fact('Department', employee.department)}
${fact('Joined', employee.joiningDate ? date(employee.joiningDate) : null)}${fact('Monthly Salary', formatMoney(monthly))}
${fact('Issued', date(new Date().toISOString()))}</table></div>
<div><div class="net">${money(f?.net)}</div><div class="muted">Total Net Pay</div>
<table class="days">${days.map(([l, n]) => row(l, String(n))).join('')}</table></div></div>
<h2>Income details</h2><div class="cols"><div><table>
${row('Earnings', 'Amount', 'head')}${row('Earned Salary', money(f?.earnings.salary))}${row('Allowance', money(f?.earnings.allowance))}
${row(totals.overtimeMinutes > 0 ? `Overtime (${formatMinutes(totals.overtimeMinutes)})` : 'Overtime', money(f?.earnings.overtime))}
${f?.earnings.other ? row('Other Additions', money(f.earnings.other)) : ''}${row('Gross Earnings', money(f?.gross), 'total')}
</table></div><div><table>
${row('Deductions', 'Amount', 'head')}${row(f?.pfPercent ? `PF (${f.pfPercent}%)` : 'PF', money(f?.deductions.pf))}
${f?.deductions.other ? row('Other Deductions', money(f.deductions.other)) : ''}${row('Total Deductions', money(f?.totalDeductions), 'total')}
</table></div></div>
<h2>Total net payable</h2><div class="net">${money(f?.net)}</div>
<div class="muted">${f ? esc(`Amount In Words: ${amountInWords(f.net)}`) : 'No salary has been set for this period.'}</div>
<footer>– This is a system-generated document. –</footer></body></html>`;
}

const LOGO_MS = 3_000;
const PRINT_MS = 20_000;
/** Logos already read, by address without its signature, which changes every few minutes. */
const logos = new Map<string, string>();

/**
 * The logo as text inside the slip. As a link, the print screen waited for it to download,
 * with no limit: on a weak signal "Preparing slip…" never ended. Too slow, or not
 * readable: the slip goes without it.
 */
async function logoData(url: string): Promise<string | null> {
  const key = url.split('?')[0] ?? url;
  const known = logos.get(key);
  if (known) return known;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOGO_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return null;
    const blob = await response.blob();
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('logo not readable'));
      reader.readAsDataURL(blob);
    });
    logos.set(key, data);
    return data;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Opens the phone's print screen with the slip; "Save as PDF" there downloads it. */
export async function printSlip(data: SlipPayload): Promise<void> {
  const { company } = data;
  const logoUrl = company.logoUrl ? await logoData(company.logoUrl) : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new ApiError(0, 'SLIP_NOT_READY', 'The slip did not open. Try again.')),
      PRINT_MS,
    );
  });
  try {
    await Promise.race([Print.printAsync({ html: slipHtml({ ...data, company: { ...company, logoUrl } }) }), tooLong]);
  } finally {
    clearTimeout(timer);
  }
}
