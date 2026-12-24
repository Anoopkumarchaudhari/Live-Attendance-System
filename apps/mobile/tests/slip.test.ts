import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SlipPayload } from '../src/payroll/slip';

const printed = vi.hoisted(() => ({ html: [] as string[], opens: true }));
vi.mock('expo-print', () => ({
  printAsync: ({ html }: { html: string }) => {
    printed.html.push(html);
    return printed.opens ? Promise.resolve() : new Promise(() => undefined);
  },
}));

const month = { payable: null, grossEarned: '0', allowance: '0', overtimePay: '0', pfAmount: '0', pfPercent: '0', warningFlags: [], monthlySalary: null };
const slip = {
  from: '2026-12-01',
  to: '2026-12-31',
  employee: { name: 'Test Person', employeeCode: 'E1', department: null, joiningDate: null },
  company: { name: 'Acme', logoUrl: 'https://files.test/logo.png?sig=1' },
  months: [month],
  totals: { payable: null, presentDays: 0, halfDays: 0, absentDays: 0, leaveDays: 0, paidLeaveDays: 0, weekOffDays: 0, holidayDays: 0, overtimeMinutes: 0 },
} as unknown as SlipPayload;

const realFetch = globalThis.fetch;
afterEach(() => {
  vi.stubGlobal('fetch', realFetch);
  vi.useRealTimers();
  printed.html.length = 0;
  printed.opens = true;
});

describe('the salary slip', () => {
  it('goes without the logo when it does not come in 3 seconds', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', (_: string, init: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))),
    );
    const { printSlip } = await import('../src/payroll/slip');
    const done = printSlip(slip);
    await vi.advanceTimersByTimeAsync(3_000);
    await done;
    expect(printed.html[0]).toContain('Acme');
    expect(printed.html[0]).not.toContain('<img');
  });

  it('carries the logo inside, never as a link the print screen must wait for', async () => {
    vi.stubGlobal('fetch', async () => new Response(new Blob(['x'], { type: 'image/png' })));
    vi.stubGlobal('FileReader', class {
      result = '';
      onload = () => undefined;
      readAsDataURL() {
        this.result = 'data:image/png;base64,eA==';
        queueMicrotask(() => this.onload());
      }
    });
    const { printSlip } = await import('../src/payroll/slip');
    await printSlip(slip);
    expect(printed.html[0]).toContain('<img src="data:image/png;base64,eA==">');
    expect(printed.html[0]).not.toContain('files.test');
  });

  it('says so when the print screen never opens', async () => {
    vi.useFakeTimers();
    printed.opens = false;
    const { printSlip } = await import('../src/payroll/slip');
    const done = expect(printSlip({ ...slip, company: { name: 'Acme', logoUrl: null } })).rejects.toThrow('did not open');
    await vi.advanceTimersByTimeAsync(20_000);
    await done;
  });
});
