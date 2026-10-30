import { formatDate } from './dates';

/**
 * The employee ID card's rules, kept apart from how the card is drawn
 * (components/console/EmployeeCard.tsx) so each can be tested without a DOM.
 */

/** "Anoop Kumar" → "AK"; a single name gives one letter; nothing gives "?". */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.slice(0, 2).map((word) => word.charAt(0).toUpperCase());
  return letters.join('') || '?';
}

// ---------------------------------------------------------------------------
// Code 128, subset B
// ---------------------------------------------------------------------------

/**
 * The GS1 Code 128 symbol table: six bar/space widths per symbol, bars and spaces
 * alternating starting with a bar, eleven modules each; the stop symbol has seven
 * widths and thirteen modules. Index is the symbol value, which for subset B is the
 * ASCII code minus 32.
 */
const CODE128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
] as const;

const START_B = 104;
const STOP = 106;

export interface Barcode {
  /** Alternating bar and space widths in modules, starting with a bar. */
  widths: number[];
  /** The check symbol's value — what a reader recomputes to accept the code. */
  checksum: number;
  /** Total width in modules, for the SVG's viewBox. */
  modules: number;
}

/**
 * A Code 128B barcode of printable ASCII. Anything outside 32–126 is replaced by a
 * space rather than refused: a card with a slightly wrong code is better than no card,
 * and an employee code here is letters and digits anyway.
 */
export function code128(value: string): Barcode {
  const values = [...value].map((char) => {
    const code = char.charCodeAt(0);
    return code >= 32 && code <= 126 ? code - 32 : 0;
  });

  let sum = START_B;
  values.forEach((v, index) => {
    sum += v * (index + 1);
  });
  const checksum = sum % 103;

  const symbols = [START_B, ...values, checksum, STOP];
  const widths: number[] = [];
  for (const symbol of symbols) {
    const pattern = CODE128_PATTERNS[symbol];
    if (!pattern) throw new Error(`Code 128: no pattern for ${symbol}`);
    for (const digit of pattern) widths.push(Number(digit));
  }

  return {
    widths,
    checksum,
    modules: widths.reduce((total, width) => total + width, 0),
  };
}

// ---------------------------------------------------------------------------
// What the card says
// ---------------------------------------------------------------------------

export interface CardEmployee {
  id: string;
  name: string;
  employeeCode: string | null;
  department: string | null;
  email: string;
  phone: string | null;
  joiningDate: string | null;
}

export interface CardLine {
  label: string;
  value: string;
}

/**
 * The labelled lines on the front, in order. Email is always there — it is how the
 * person signs in — and a line with nothing to say is left out rather than printed as
 * a dash: a card is not a form.
 */
export function cardLines(employee: CardEmployee): CardLine[] {
  const lines: CardLine[] = [
    { label: 'Employee ID', value: employee.employeeCode ?? '—' },
    { label: 'Email', value: employee.email },
  ];
  if (employee.phone) lines.push({ label: 'Phone', value: employee.phone });
  if (employee.joiningDate) lines.push({ label: 'Joined', value: formatDate(employee.joiningDate) });
  return lines;
}

/** Where the QR code sends a phone: this person, in the console, behind a sign-in. */
export function consoleLink(employeeId: string, origin: string): string {
  return `${origin.replace(/\/$/, '')}/owner/employees?employee=${encodeURIComponent(employeeId)}`;
}

export interface CardAddress {
  line1: string | null;
  line2: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
}

/** The address as it is written on an envelope: street lines, then "City, State 123456". */
export function addressLinesOf(address: CardAddress): string[] {
  const cityLine = [
    [address.city, address.state].filter(Boolean).join(', '),
    address.pincode ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  return [address.line1, address.line2, cityLine].filter((line): line is string => Boolean(line));
}

/** The back of the card, with the company's name in the first line. */
export const GUIDELINES: readonly string[] = [
  'This card is the property of {company}.',
  'Wear it at all times on company premises.',
  'Do not lend it to anyone.',
  'Report loss or damage to HR at once.',
  'This card is not transferable.',
];

export function guidelinesFor(companyName: string): string[] {
  return GUIDELINES.map((line) => line.replace('{company}', companyName));
}

// ---------------------------------------------------------------------------
// The card grid
// ---------------------------------------------------------------------------

/** The company half of every card, fetched once for a whole grid. */
export interface CardContext {
  company: {
    name: string;
    companyCode: string;
    logoUrl: string | null;
    address: CardAddress;
  };
  signing: {
    signatoryName: string | null;
    signatoryTitle: string | null;
    signatureUrl: string | null;
  };
}

/**
 * The search over the roster: anywhere in the name, the code, the department or the
 * email, case-insensitive, every word of the query having to match somewhere. Empty
 * matches everyone.
 */
export function matchesSearch(
  employee: { name: string; employeeCode: string | null; department: string | null; email: string },
  query: string,
): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [employee.name, employee.employeeCode ?? '', employee.department ?? '', employee.email]
    .join(' ')
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/** The printed sheet, as pages of `perPage` people. */
export function cardPages<T>(cards: readonly T[], perPage: number): T[][] {
  const size = Math.max(1, Math.floor(perPage));
  const pages: T[][] = [];
  for (let i = 0; i < cards.length; i += size) pages.push(cards.slice(i, i + size));
  return pages;
}
