import type {
  LetterField,
  LetterKind,
  LetterLetterhead,
  LetterPage,
  LetterSigner,
} from '@liveattendance/shared';

/**
 * The parts of a letter that are rules rather than rendering.
 *
 * A letter is the owner's wording with BLANKS in it — `{{employee_name}}`, `{{designation}}`
 * — and a blank is filled when a letter is made for one person. Everything about that
 * lives here: which blanks the console can fill by itself, which ones it has to ask for,
 * and what a page looks like once they are filled.
 *
 * IN lib/ AND FREE OF REACT for the reason lib/delegateNav.ts gives: a blank filled with
 * the wrong value, or left as raw braces on a letter somebody signs, is silent. There is
 * no DOM test setup in this app, so a rule left inside a component is a rule nothing can
 * check. tests/letters.test.ts checks these.
 */

export type { LetterField, LetterKind, LetterLetterhead, LetterPage, LetterSigner };

/** What each kind is called on screen. "Leaving letter" is the owner's own word for it. */
export const LETTER_LABEL: Record<LetterKind, { title: string; lower: string }> = {
  offer: { title: 'Offer letter', lower: 'offer letter' },
  leaving: { title: 'Leaving letter', lower: 'leaving letter' },
};

export const SIGNER_OPTIONS: readonly { value: LetterSigner; label: string }[] = [
  { value: 'owner', label: 'Owner — signature and stamp' },
  { value: 'employee', label: 'Employee' },
  { value: 'both', label: 'Both — owner and employee' },
  { value: 'none', label: 'Nobody — no signature on this page' },
];

/**
 * The blanks the console fills by itself, from the employee's record and the company's.
 *
 * `sample` is what a design is previewed with before any employee has been chosen: a
 * layout judged with `{{employee_name}}` printed across it is judged on the braces.
 */
export const KNOWN_BLANKS = [
  { key: 'employee_name', label: 'Employee name', sample: 'Asha Verma' },
  { key: 'employee_code', label: 'Employee ID', sample: 'EMP1001' },
  { key: 'department', label: 'Department', sample: 'Operations' },
  { key: 'joining_date', label: 'Date of joining', sample: '01-04-2026' },
  { key: 'monthly_salary', label: 'Monthly salary', sample: '₹25,000.00' },
  { key: 'annual_salary', label: 'Annual salary', sample: '₹3,00,000.00' },
  { key: 'employee_email', label: 'Employee email', sample: 'asha@example.com' },
  { key: 'employee_phone', label: 'Employee phone', sample: '98765 43210' },
  {
    key: 'employee_address',
    label: 'Employee address',
    sample: '22 Lake View, Mysuru, Karnataka',
  },
  { key: 'company_name', label: 'Company name', sample: 'Your Company' },
  { key: 'issue_date', label: 'Date of the letter', sample: '03-10-2026' },
  { key: 'signatory_name', label: 'Name of the signatory', sample: 'Authorised signatory' },
] as const;

export type KnownBlank = (typeof KNOWN_BLANKS)[number]['key'];

const KNOWN: ReadonlyMap<string, (typeof KNOWN_BLANKS)[number]> = new Map(
  KNOWN_BLANKS.map((blank) => [blank.key, blank]),
);

/**
 * `{{ anything like this }}`.
 *
 * LETTERS, DIGITS, SPACES AND UNDERSCORES, starting with a letter, and no longer than a
 * label could sensibly be. Deliberately not "anything between braces": a stray `{{` in a
 * salary clause would otherwise swallow the paragraph after it into one enormous blank.
 */
const BLANK = /\{\{\s*([A-Za-z][A-Za-z0-9_ ]{0,39}?)\s*\}\}/g;

/**
 * One name for one blank, however it was typed.
 *
 * `{{Last Working Day}}`, `{{last_working_day}}` and `{{ last working day }}` are the same
 * blank to the person who wrote them, so they must be the same key — or the form asks for
 * the date three times and fills one of them.
 */
export function blankKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '_');
}

/** "last_working_day" -> "Last working day", for a blank the console has no name for. */
export function blankLabel(key: string): string {
  const known = KNOWN.get(key);
  if (known) return known.label;
  const words = key.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Every blank in a piece of text, once each, in the order they first appear. */
export function blanksIn(text: string): string[] {
  const seen = new Set<string>();
  for (const match of text.matchAll(BLANK)) {
    if (match[1]) seen.add(blankKey(match[1]));
  }
  return [...seen];
}

/** Every blank a letter uses, across every page's heading, text and field values. */
export function blanksInPages(pages: readonly LetterPage[]): string[] {
  return blanksIn(
    pages
      .flatMap((page) => [page.heading, page.body, ...page.fields.map((field) => field.value)])
      .join('\n'),
  );
}

/**
 * The blanks a letter uses that the console CANNOT fill — the ones to ask the owner for
 * when a letter is made. "Designation" and "Last working day" are the usual two: neither
 * is on an employee's record.
 */
export function blanksToAsk(pages: readonly LetterPage[]): string[] {
  return blanksInPages(pages).filter((key) => !KNOWN.has(key));
}

/**
 * A ruled gap, long enough to write in.
 *
 * WHAT AN UNFILLED BLANK PRINTS AS. Never the braces: `{{designation}}` on a letter
 * somebody is about to sign is a mistake the reader cannot recover from, whereas a line is
 * something they can fill in by hand and initial.
 */
export const UNFILLED = '______________';

/**
 * Replaces every blank in a piece of text.
 *
 * `values` is keyed by `blankKey`. A blank with no value — missing, or only spaces — is
 * handed to `missing`, which decides what an unfilled one looks like: a ruled gap on a
 * real letter, a sample or the blank's own name on a preview.
 */
export function fillText(
  text: string,
  values: Readonly<Record<string, string>>,
  missing: (key: string) => string = () => UNFILLED,
): string {
  return text.replace(BLANK, (_whole, raw: string) => {
    const key = blankKey(raw);
    const value = values[key]?.trim();
    return value ? value : missing(key);
  });
}

/**
 * A page's text, divided into the paragraphs it is drawn as.
 *
 * A BLANK LINE starts a new paragraph; a single line break stays inside one — that is
 * how a section title sits directly over its text, and how an address keeps its lines.
 * Lines of only spaces count as blank, and empty paragraphs are dropped, so the stray
 * blank lines somebody leaves at the end of a box do not become gaps on the page.
 */
export function paragraphsOf(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== '');
}

/**
 * The opposite of `paragraphsOf`: a page's paragraphs as one piece of text to edit.
 *
 * The two ROUND-TRIP — `paragraphsOf(textOf(p))` is `p` — which is what lets a saved
 * letter be opened in a text box and saved again untouched without a single line moving.
 */
export function textOf(paragraphs: readonly string[]): string {
  return paragraphs.join('\n\n');
}

/** A page with nothing left to fill in — what the document component draws. */
export interface FilledPage {
  heading: string;
  /** Paragraphs. A blank line in the wording starts a new one. */
  paragraphs: string[];
  fields: LetterField[];
  signer: LetterSigner;
}

/**
 * Fills every page of a letter.
 *
 * A FIELD WITH NO VALUE IS DROPPED rather than printed as a label over a gap. A field's
 * value is asked for when the letter is made, so one left empty there is one the owner
 * chose not to use for this person — "Probation period" on a letter for somebody who has
 * none. An unfilled blank INSIDE a value still prints as a ruled gap, like any other.
 */
export function fillPages(
  pages: readonly LetterPage[],
  values: Readonly<Record<string, string>>,
  missing?: (key: string) => string,
): FilledPage[] {
  return pages.map((page) => ({
    heading: fillText(page.heading, values, missing),
    paragraphs: paragraphsOf(fillText(page.body, values, missing)),
    fields: page.fields
      .filter((field) => field.value.trim() !== '')
      .map((field) => ({
        label: field.label,
        value: fillText(field.value, values, missing),
      })),
    signer: page.signer,
  }));
}

/**
 * A GUESS, from the text alone, at how tightly a page has to be set to stay on one sheet.
 *
 * WHY A PAGE IS EVER SET SMALLER. A page of the letter is a sheet of paper, and what does
 * not fit on it runs on to a second sheet with no letterhead above it. But what an owner
 * puts on a page is decided by what belongs together — "pay, hours, holidays and leave"
 * is one page of an appointment letter and seven sections long — not by how many lines
 * fit. So a full page is set a little smaller and closer rather than broken, the way a
 * word processor's "shrink to fit" does it.
 *
 * THIS IS NOT WHAT DECIDES THE SIZE A LETTER IS PRINTED AT. It was, briefly, and it let a
 * page through that was one line too long: a count of characters cannot know that one
 * design's letterhead is taller than another's. The sheet now MEASURES ITSELF once it is
 * laid out and tightens until it fits (`LetterSheet` in components/letters/LetterDocument),
 * and that measurement is the truth.
 *
 * WHAT THE GUESS IS STILL FOR — the two places with no laid-out page to measure:
 *
 *   The design screen's early warning, shown beside the text box while the owner is
 *   still typing, before they have scrolled down to any preview.
 *
 *   A copy of the letter that is not laid out at all (`display: none`), which would
 *   otherwise have to assume the largest size.
 *
 * COUNTED FOR THE WORST CASE: the design with the tallest letterhead and the narrowest
 * column, so that where it is wrong it is wrong on the side of warning too soon.
 */
export type PageFit = 'normal' | 'compact' | 'dense' | 'overflow';

/** Characters to a line at the normal size, in the narrowest design's column. */
const LINE_CHARS = 92;

export function pageFit(page: FilledPage): PageFit {
  // A heading is larger than a line of text and has space under it.
  let lines = page.heading ? 2.4 : 0;

  for (const paragraph of page.paragraphs) {
    for (const line of paragraph.split('\n')) {
      lines += Math.max(1, Math.ceil(line.length / LINE_CHARS));
    }
    // The gap after a paragraph, as a share of a line.
    lines += 0.6;
  }

  // A row of the fields table is a line and a rule.
  lines += page.fields.length * 1.5;
  // The signatures: the space to sign in, the rule, and three lines under it.
  if (page.signer !== 'none') lines += 8;

  /*
   * The thresholds are the height left for text on the tightest design — about 195mm —
   * divided by one line at each setting (5.9mm, 4.9mm, 4.4mm). They are compared with a
   * count taken at the NORMAL size's line length; a smaller size fits more characters to
   * a line, so the tighter settings have a little more room than this says, and that
   * slack is the margin for error in the estimate.
   */
  if (lines <= 32) return 'normal';
  if (lines <= 42) return 'compact';
  if (lines <= 47) return 'dense';
  return 'overflow';
}

/**
 * The line of a paragraph that is set in bold — a section title or a subject line.
 *
 * WHY THERE IS ANY FORMATTING AT ALL. The wording is plain text in a box, typed by
 * somebody running a business, and it should stay that: no toolbar, no markup to learn.
 * But an appointment letter is a list of numbered sections, and without one piece of
 * emphasis "3. Working Hours" is indistinguishable from the sentence under it and the
 * page reads as a wall.
 *
 * So the emphasis is INFERRED from how such a letter is already written, by two rules
 * narrow enough that nobody trips them by accident:
 *
 *   "Subject: …"            always. It is the one line of a formal letter that is
 *                           conventionally bold, and nothing else starts that way.
 *   "3. Working Hours"      a short numbered line WITH TEXT UNDER IT IN THE SAME
 *                           PARAGRAPH. The text under it is the whole distinction: a
 *                           numbered clause that is its own paragraph — "2. Either party
 *                           may end this employment…" — is a sentence, and stays plain.
 *
 * Returns the title and what follows it, or null when the paragraph has no such line.
 * Here rather than in the document component so the rule can be tested without a DOM.
 */
export function leadLine(paragraph: string): { title: string; rest: string } | null {
  const cut = paragraph.indexOf('\n');
  const first = cut === -1 ? paragraph : paragraph.slice(0, cut);
  const rest = cut === -1 ? '' : paragraph.slice(cut + 1);

  // A title is short. A long first line is a sentence that happens to start with a
  // number or the word "Subject", and bolding a sentence is worse than bolding nothing.
  if (first.length > 80) return null;

  if (/^subject\s*:/i.test(first)) return { title: first, rest };
  if (rest !== '' && /^\d{1,2}\.\s*\S/.test(first)) return { title: first, rest };
  return null;
}

/**
 * What a blank shows as on a PREVIEW, where there is no employee yet.
 *
 * A known blank gets its sample, so the page reads as a letter. One the console cannot
 * fill gets its own name in brackets — "[Designation]" — which tells the owner both that
 * the blank was understood and that they will be asked for it.
 */
export function previewValue(key: string): string {
  return KNOWN.get(key)?.sample ?? `[${blankLabel(key)}]`;
}

/** The employee record a letter is filled from — the shape of /owner/letters/recipients/:id. */
export interface LetterRecipient {
  id: string;
  name: string;
  employeeCode: string | null;
  email: string;
  phone: string | null;
  department: string | null;
  joiningDate: string | null;
  status: string;
  address: { full: string | null; district: string | null; state: string | null };
  monthlySalary: string | null;
  allowance: string | null;
}

/**
 * The known blanks, filled from one person's record.
 *
 * FORMATTERS ARE PASSED IN so this stays free of the browser: money and dates are written
 * one way across the product (lib/useApi, lib/dates), and reaching for them here would
 * pull the whole fetch layer into a file that is otherwise arithmetic.
 *
 * A VALUE THAT IS NOT ON RECORD IS AN EMPTY STRING, never a dash. An empty value prints
 * as a ruled gap to be completed by hand; an em dash would print as "your salary will
 * be —", which reads as a decision.
 *
 * `annual_salary` is twelve months of the monthly figure and nothing else — no allowance,
 * no deductions. It is what "per annum" means on an offer letter, and anything cleverer
 * would be a number the payroll engine does not agree with.
 */
export function recipientValues(
  recipient: LetterRecipient,
  context: { companyName: string; signatoryName: string; issueDate: string },
  format: { money: (value: string) => string; date: (value: string) => string },
): Record<KnownBlank, string> {
  const salary = recipient.monthlySalary;
  const address = [recipient.address.full, recipient.address.district, recipient.address.state]
    .map((part) => part?.trim() ?? '')
    .filter((part) => part !== '')
    .join(', ');

  return {
    employee_name: recipient.name,
    employee_code: recipient.employeeCode ?? '',
    department: recipient.department ?? '',
    joining_date: recipient.joiningDate ? format.date(recipient.joiningDate) : '',
    monthly_salary: salary === null ? '' : format.money(salary),
    annual_salary: salary === null ? '' : format.money((Number(salary) * 12).toFixed(2)),
    employee_email: recipient.email,
    employee_phone: recipient.phone ?? '',
    employee_address: address,
    company_name: context.companyName,
    issue_date: context.issueDate,
    signatory_name: context.signatoryName,
  };
}

/** The company record a letterhead is first filled from — the shape of /owner/profile. */
export interface LetterProfile {
  company: {
    name: string;
    logoUrl: string | null;
    gstin: string | null;
    address: {
      line1: string | null;
      line2: string | null;
      city: string | null;
      state: string | null;
      pincode: string | null;
      country: string | null;
    };
  };
  owner: { name: string; email: string; phone: string | null; employeeCode?: string | null };
}

/**
 * Who a design is previewed for, before any employee has been chosen: THE OWNER.
 *
 * It was an invented person — "Asha Verma, EMP1001" — and an owner looking at their own
 * letter met a name they had never heard of, printed over a line asking for a signature.
 * The honest reading of that is "who is this, and why are they on my company's letter?".
 *
 * The owner is the one real person the console always has, and they are on the roster
 * like everybody else (they punch in too), so the preview is drawn for them: their name,
 * their employee ID, their email and phone. A design is then judged on a letter that
 * could actually be issued, addressed to somebody the reader recognises.
 *
 * ONLY WHAT IS ON THEIR RECORD. A value the owner has not entered — a phone, say — is
 * left empty here, and `fillPages` then falls back to `previewValue` for it. Department,
 * joining date and salary are not on the profile at all, so those stay samples.
 */
export function previewValues(
  profile: LetterProfile,
  context: { companyName: string; signatoryName: string },
): Record<string, string> {
  return {
    company_name: context.companyName,
    signatory_name: context.signatoryName,
    employee_name: profile.owner.name,
    employee_code: profile.owner.employeeCode ?? '',
    employee_email: profile.owner.email,
    employee_phone: profile.owner.phone ?? '',
  };
}

/**
 * The letterhead as the profile has it.
 *
 * The address is laid out the way it is written on an envelope — street, then the second
 * line, then "City, State PIN" — and a part that was never entered leaves no gap and no
 * dangling comma. The country is left off: every address here is an Indian one, and a
 * letterhead that ends in "IN" is a database column, not an address.
 */
export function letterheadFromProfile(profile: LetterProfile): LetterLetterhead {
  const { address } = profile.company;
  const cityLine = [
    [address.city, address.state].filter(Boolean).join(', '),
    address.pincode ?? '',
  ]
    .filter((part) => part !== '')
    .join(' ');

  return {
    companyName: profile.company.name,
    address: [address.line1, address.line2, cityLine]
      .map((line) => line?.trim() ?? '')
      .filter((line) => line !== '')
      .join('\n'),
    phone: profile.owner.phone ?? '',
    email: profile.owner.email,
    website: '',
    registration: profile.company.gstin ? `GSTIN ${profile.company.gstin}` : '',
  };
}

/**
 * Where an owner starts from — a complete, ordinary letter, not an empty page.
 *
 * Somebody opening this screen for the first time has never written a letter template and
 * should not have to learn what a blank is before they can see one work. So the starting
 * point is a letter they could issue as it stands, written with the blanks already in it,
 * which they then change to say what their company actually says.
 *
 * THE OFFER LETTER IS THREE PAGES, each a different kind of thing and each headed for
 * what it is:
 *
 *   Offer of Employment          the letter itself — a short offer, then the particulars
 *                                of the appointment as a table of fields, signed by the
 *                                company.
 *   Terms of Employment          seven numbered sections: pay, hours, probation, terms,
 *                                the holiday list, the leave policy, the appraisal.
 *   Confidentiality and          the undertaking, on a page of its own where it reads as
 *   Non-Disclosure               the separate promise it is — and under it the
 *                                acceptance, signed by the employee.
 *
 * THE PARTICULARS ARE FIELDS, NOT SENTENCES. Designation, responsibility, department,
 * joining date and salary are what a reader looks the letter up for a year later, and a
 * table is where they are found without reading a paragraph. RESPONSIBILITY is its own
 * field beside the designation: "Web Developer" says what somebody is called and not
 * what they are answerable for, and that second thing is what a dispute turns on.
 *
 * A SECTION'S TITLE AND ITS TEXT SHARE A PARAGRAPH — one line break between them, not a
 * blank line. That is what makes `leadLine` set the title in bold.
 *
 * THE HOLIDAY LIST IS ONE LINE, bulleted along it rather than down the page. Eight
 * holidays one under another took a third of the sheet and pushed the leave policy they
 * belong with on to the next one.
 *
 * THE HOLIDAY LIST AND THE LEAVE RULES ARE WORDING, NOT DATA. They are not read from the
 * Holidays screen or the Rules screen: a letter is what was promised to one person on one
 * day, and it must not change under them because a rule was edited afterwards. The owner
 * edits the list here to match what their company observes.
 *
 * THE CONFIDENTIALITY PAGE NAMES NO PARTICULAR COMPANY OR PERSON. This is what EVERY
 * company starts from, so it says "{{company_name}}, its group companies and any other
 * associated entity" and "the employee"; an owner whose undertaking has to list
 * particular ventures by name types them into that sentence on the Design screen.
 */
export function defaultPages(kind: LetterKind): LetterPage[] {
  if (kind === 'offer') {
    return [
      {
        heading: 'Offer of Employment',
        body:
          'Date: {{issue_date}}\n\n' +
          'Dear {{employee_name}},\n\n' +
          'We are pleased to offer you the position of {{designation}} at ' +
          '{{company_name}}. We were impressed with your background and believe you ' +
          'will be a valuable member of our team.\n\n' +
          'Your employment will begin on {{joining_date}}. Your monthly salary will be ' +
          '{{monthly_salary}}, payable at the end of each month, subject to the ' +
          'deductions required by law.\n\n' +
          'The details of your appointment are set out below. Please read the terms on ' +
          'the next page, and sign and return a copy of this letter to confirm that you ' +
          'accept.\n\n' +
          'We look forward to welcoming you.',
        signer: 'owner',
        fields: [
          { label: 'Designation', value: '{{designation}}' },
          { label: 'Responsibility', value: '{{responsibility}}' },
          { label: 'Department', value: '{{department}}' },
          { label: 'Date of joining', value: '{{joining_date}}' },
          { label: 'Monthly salary', value: '{{monthly_salary}}' },
        ],
      },
      {
        heading: 'Terms of Employment',
        body:
          '1. Compensation\n' +
          'Your salary will be {{monthly_salary}} per month, along with applicable ' +
          'benefits as per company policy.\n\n' +
          '2. Working Hours\n' +
          'Your working hours will be from {{work_start_time}} to {{work_end_time}}, ' +
          '{{working_days}} days a week.\n\n' +
          '3. Probation Period\n' +
          'You will be on probation for a period of {{probation_period}}, during which ' +
          'your performance will be evaluated.\n\n' +
          '4. Terms & Conditions\n' +
          '• You are required to follow all company rules and regulations.\n' +
          '• Either party may terminate this employment by giving {{notice_period}} ' +
          'notice.\n' +
          '• Any confidential information must not be disclosed to external parties.\n\n' +
          '5. Official Holiday List\n' +
          'This is to inform all employees that the company shall observe holidays ' +
          'only on the following days during the year:\n' +
          '• Republic Day • Independence Day • Gandhi Jayanti • Holi • Raksha Bandhan ' +
          '• Diwali (half day) • Christmas • New Year\n\n' +
          '6. Leave & Holiday Policy\n' +
          'This is to inform all employees regarding the company’s leave and holiday ' +
          'policy:\n' +
          'a. Weekly Off\n' +
          'Employees will be allowed one weekly day off only (Sunday).\n' +
          'b. Casual Leave and Company Rules\n' +
          'Casual leave must be approved in advance by the management.\n' +
          'Unused casual leave will not be carried forward to the next month, but will ' +
          'be paid extra in salary.\n' +
          'If any health checkup or planned leave is required, it must be informed in ' +
          'the group at least one day in advance; otherwise, any unannounced leave will ' +
          'result in a deduction of two days’ salary.\n\n' +
          '7. Salary Appraisal\n' +
          'The employee will be eligible for an annual performance appraisal, with a ' +
          'salary increment of up to 10% based on performance and company policy.',
        signer: 'none',
        fields: [],
      },
      {
        heading: 'Confidentiality and Non-Disclosure',
        body:
          '{{employee_name}} agrees that all information, discussions, documents, ' +
          'plans, strategies, financial information, business activities, operations, ' +
          'projects, intellectual property, client information, internal ' +
          'communications and any other information disclosed to or accessed by the ' +
          'employee in connection with {{company_name}}, its group companies and any ' +
          'other associated entity, project or venture shall be treated as strictly ' +
          'confidential.\n\n' +
          'The employee shall not, without prior written consent, directly or ' +
          'indirectly disclose, discuss, communicate, circulate, reproduce or share any ' +
          'such confidential information with any third party, including friends, ' +
          'relatives, employees, consultants, competitors, media or through social ' +
          'media or any other public or private platform.\n\n' +
          'This obligation shall continue during the term of this Agreement and shall ' +
          'survive the termination or expiry of the Agreement. Any unauthorized ' +
          'disclosure or misuse of confidential information shall constitute a ' +
          'material breach of this Agreement and shall entitle the concerned parties to ' +
          'take appropriate legal action and seek damages, injunctions and any other ' +
          'remedies available under applicable law.\n\n' +
          'I, {{employee_name}}, have read and understood the terms above and accept ' +
          'this offer of employment.',
        signer: 'employee',
        fields: [],
      },
    ];
  }

  return [
    {
      heading: 'Relieving Letter',
      body:
        'Date: {{issue_date}}\n\n' +
        'To whom it may concern,\n\n' +
        'This is to certify that {{employee_name}} (Employee ID {{employee_code}}) was ' +
        'employed with {{company_name}} as {{designation}} from {{joining_date}} to ' +
        '{{last_working_day}}.\n\n' +
        'Their resignation has been accepted, and they have been relieved of their ' +
        'duties with effect from the close of working hours on {{last_working_day}}. ' +
        'They have handed over all company property and there are no dues outstanding ' +
        'against them.\n\n' +
        'During their time with us we found them to be sincere and hardworking. We ' +
        'thank them for their contribution and wish them every success in the future.',
      signer: 'both',
      fields: [
        { label: 'Employee ID', value: '{{employee_code}}' },
        { label: 'Designation', value: '{{designation}}' },
        { label: 'Department', value: '{{department}}' },
        { label: 'Date of joining', value: '{{joining_date}}' },
        { label: 'Last working day', value: '{{last_working_day}}' },
      ],
    },
  ];
}

/** A new, empty page — what "Add page" appends. Signed by the owner until told otherwise. */
export function blankPage(): LetterPage {
  return { heading: '', body: '', signer: 'owner', fields: [] };
}

/** The saved wording for one kind of letter — the shape of GET /owner/letters/:kind. */
export interface LetterTemplate {
  design: number;
  letterhead: LetterLetterhead;
  pages: LetterPage[];
  updatedAt: string;
}

/** The owner's signature and the company stamp, as short-lived signed links. */
export interface LetterSigning {
  signatureUrl: string | null;
  stampUrl: string | null;
  signatoryName: string | null;
  signatoryTitle: string | null;
}

export interface LetterPayload {
  /** Null until the owner has designed this kind of letter. */
  template: LetterTemplate | null;
  signing: LetterSigning;
}

/** One row of the saved-letters list — the shape of GET /owner/letters/:kind/saved. */
export interface SavedLetterSummary {
  id: string;
  employeeId: string;
  /** As it was when the letter was saved — the list must go on saying who it was for. */
  employeeName: string;
  employeeCode: string | null;
  design: number;
  savedAt: string;
  /** When it was last corrected, or null for a letter that is exactly as it was saved. */
  editedAt: string | null;
}

/**
 * A saved letter in full: its pages ALREADY FILLED, exactly as they were printed.
 *
 * `FilledPage`, not `LetterPage` — there are no blanks left in a saved letter to fill, and
 * nothing here is looked up again when it is opened.
 */
export interface SavedLetter extends SavedLetterSummary {
  letterhead: LetterLetterhead;
  pages: FilledPage[];
  signatoryName: string;
  signatoryTitle: string;
}
