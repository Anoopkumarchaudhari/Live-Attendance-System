/** The parts of GET /me/salary (and the owner's salary view) the slip is laid out from. */
export interface SlipSource {
  months: {
    grossEarned: string;
    allowance: string;
    overtimePay: string;
    pfAmount: string;
    pfPercent: string;
    payable: string | null;
    warningFlags: string[];
  }[];
  totals: { payable: string | null };
}

/**
 * The arithmetic of laying a salary out as earnings against deductions.
 *
 * NOT A SECOND PAYROLL ENGINE. Every amount here is one the server already worked out;
 * this only arranges them so that the slip's own sum — gross earnings less total
 * deductions — comes to the payable printed under it. In whole paise, so no float is
 * ever added to another.
 */

export interface SlipFigures {
  earnings: { salary: string; allowance: string; overtime: string; other: string | null };
  gross: string;
  deductions: { pf: string; other: string | null };
  totalDeductions: string;
  net: string;
  /** The one PF rate the period was paid under, or null when it changed partway. */
  pfPercent: string | null;
  /** Deductions came to more than the earnings, and the payable was held at zero. */
  clamped: boolean;
}

const toPaise = (amount: string): number => Math.round(Number(amount) * 100);
const fromPaise = (paise: number): string => (paise / 100).toFixed(2);

/** Null when no month in the period has a salary set: there is nothing honest to total. */
export function slipFigures(data: SlipSource): SlipFigures | null {
  if (data.totals.payable === null) return null;

  /*
   * ONLY THE MONTHS THAT WERE PAID. The server's `totals.allowance` includes a month
   * whose salary was never set, and its `totals.payable` does not — adding that
   * allowance to the earnings would print a sum that does not reach its own answer.
   */
  const paid = data.months.filter((month) => month.payable !== null);
  const sum = (pick: (month: (typeof paid)[number]) => string) =>
    paid.reduce((total, month) => total + toPaise(pick(month)), 0);

  const salary = sum((month) => month.grossEarned);
  const allowance = sum((month) => month.allowance);
  const overtime = sum((month) => month.overtimePay);
  const pf = sum((month) => month.pfAmount);
  const net = toPaise(data.totals.payable);
  const clamped = paid.some((month) => month.warningFlags.includes('NEGATIVE_PAYABLE_CLAMPED'));

  let gross = salary + allowance + overtime;
  let totalDeductions = pf;
  let other = net + pf - gross;

  /*
   * WHAT IS LEFT OVER IS ONE OF THREE THINGS.
   *
   *   - A clamped month: the payable was raised to zero. That is not an earning, so the
   *     rows are left alone and the slip says what happened instead.
   *   - Rounding. The engine rounds the payable from full precision and each part on its
   *     own, so a month can be out by up to two paise. The gross takes it, which keeps
   *     "gross less deductions" exact.
   *   - A custom amount on the pay record, which the response carries inside the payable
   *     and nowhere else. It is money, so it gets a line.
   */
  if (clamped) {
    other = 0;
  } else if (Math.abs(other) <= 2 * paid.length) {
    gross += other;
    other = 0;
  } else if (other > 0) {
    gross += other;
  } else {
    totalDeductions -= other;
  }

  const rates = new Set(paid.map((month) => Number(month.pfPercent)));

  return {
    earnings: {
      salary: fromPaise(salary),
      allowance: fromPaise(allowance),
      overtime: fromPaise(overtime),
      other: other > 0 ? fromPaise(other) : null,
    },
    gross: fromPaise(gross),
    deductions: { pf: fromPaise(pf), other: other < 0 ? fromPaise(-other) : null },
    totalDeductions: fromPaise(totalDeductions),
    net: fromPaise(net),
    pfPercent: rates.size === 1 ? String([...rates][0]) : null,
    clamped,
  };
}

const ONES =
  ' One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen'.split(
    ' ',
  );
const TENS = '  Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety'.split(' ');

const SCALES = [
  [10_000_000, 'Crore'],
  [100_000, 'Lakh'],
  [1_000, 'Thousand'],
  [100, 'Hundred'],
] as const;

const join = (...parts: string[]) => parts.filter(Boolean).join(' ');

/** Indian grouping: crore, lakh, thousand, hundred. Empty for zero. */
function words(value: number): string {
  for (const [size, name] of SCALES) {
    if (value >= size) return join(words(Math.floor(value / size)), name, words(value % size));
  }
  if (value < 20) return ONES[value] ?? '';
  return join(TENS[Math.floor(value / 10)] ?? '', ONES[value % 10] ?? '');
}

/** "Rupees One Lakh Five and Fifty Paise Only", as a cheque has it. */
export function amountInWords(amount: string): string {
  const paise = toPaise(amount);
  const rupees = words(Math.floor(paise / 100)) || 'Zero';
  const rest = words(paise % 100);
  return join('Rupees', rupees, rest && `and ${rest} Paise`, 'Only');
}
