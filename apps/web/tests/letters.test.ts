import { describe, expect, it } from 'vitest';
import { LetterTemplateRequest } from '@liveattendance/shared';
import {
  UNFILLED,
  blankKey,
  blankLabel,
  blanksIn,
  blanksInPages,
  blanksToAsk,
  defaultPages,
  fillPages,
  fillText,
  leadLine,
  letterheadFromProfile,
  pageFit,
  paragraphsOf,
  previewValue,
  previewValues,
  recipientValues,
  textOf,
  type LetterPage,
  type LetterProfile,
  type LetterRecipient,
} from '../lib/letters';
import { clearPaper } from '../lib/boundedPng';

/**
 * The rules of a letter, apart from how it is drawn.
 *
 * Every failure here is SILENT and ends up on paper: a blank filled with the wrong
 * person's value, braces printed on a letter somebody signs, a salary of zero for an
 * employee whose pay was never entered. None of them throws. That is why this logic lives
 * in lib/ and is checked here rather than trusted inside a component.
 */

const page = (overrides: Partial<LetterPage> = {}): LetterPage => ({
  heading: '',
  body: '',
  signer: 'owner',
  fields: [],
  ...overrides,
});

describe('finding the blanks in a letter', () => {
  it('treats one blank typed three ways as one blank', () => {
    // The owner types what they mean; whether they used a space, an underscore or a
    // capital is not something they should have to be consistent about.
    expect(blankKey('Last Working Day')).toBe('last_working_day');
    expect(
      blanksIn('{{Last Working Day}} and {{last_working_day}} and {{ last  working day }}'),
    ).toEqual(['last_working_day']);
  });

  it('lists them once each, in the order the letter reads', () => {
    expect(
      blanksIn('Dear {{employee_name}}, you join on {{joining_date}}, {{employee_name}}.'),
    ).toEqual(['employee_name', 'joining_date']);
  });

  it('does not mistake a stray pair of braces for a blank', () => {
    // An unclosed `{{` must not swallow the rest of the paragraph into one huge blank.
    expect(blanksIn('Salary {{ is paid monthly. See clause {{notice_period}}.')).toEqual([
      'notice_period',
    ]);
    expect(blanksIn('{{}} {{ }} {{123}}')).toEqual([]);
  });

  it('looks in the heading, the text and the field values of every page', () => {
    const pages = [
      page({ heading: '{{company_name}}', body: 'Dear {{employee_name}}' }),
      page({ fields: [{ label: 'Role', value: '{{designation}}' }] }),
    ];
    expect(blanksInPages(pages)).toEqual(['company_name', 'employee_name', 'designation']);
  });

  it('asks only for the blanks an employee record cannot fill', () => {
    const pages = [
      page({ body: '{{employee_name}} as {{designation}} until {{last_working_day}}' }),
    ];
    expect(blanksToAsk(pages)).toEqual(['designation', 'last_working_day']);
  });

  it('names a blank the console has never heard of from its own key', () => {
    expect(blankLabel('employee_code')).toBe('Employee ID');
    expect(blankLabel('notice_period')).toBe('Notice period');
  });
});

describe('filling a letter in', () => {
  it('replaces every use of a blank, however it was typed', () => {
    expect(
      fillText('Dear {{Employee Name}}, welcome {{employee_name}}.', {
        employee_name: 'Asha',
      }),
    ).toBe('Dear Asha, welcome Asha.');
  });

  /**
   * THE ONE THAT MATTERS MOST. A letter with `{{designation}}` printed on it is a mistake
   * its reader cannot recover from; a ruled gap is something they can write in.
   */
  it('prints a ruled gap for a blank with no value — never the braces', () => {
    const text = fillText('You join as {{designation}}.', {});
    expect(text).toBe(`You join as ${UNFILLED}.`);
    expect(text).not.toContain('{{');

    // Spaces are not a value: a box somebody tabbed through must not print as a hole
    // exactly as wide as the spaces they left in it.
    expect(fillText('As {{designation}}.', { designation: '   ' })).toBe(`As ${UNFILLED}.`);
  });

  it('splits the text into paragraphs on a blank line, and keeps single line breaks', () => {
    const [filled] = fillPages([page({ body: 'One\ntwo\n\n\nThree\n   \nFour' })], {});
    expect(filled?.paragraphs).toEqual(['One\ntwo', 'Three', 'Four']);
  });

  it('drops a field left empty, and keeps one whose blank is merely unfilled', () => {
    const [filled] = fillPages(
      [
        page({
          fields: [
            { label: 'Probation', value: '' },
            { label: 'Designation', value: '{{designation}}' },
            { label: 'Department', value: '{{department}}' },
          ],
        }),
      ],
      { department: 'Stores' },
    );
    // "Probation" was never given a value for this person, so it is not on their letter.
    // "Designation" was asked for and not answered, which prints as a gap to write in.
    expect(filled?.fields).toEqual([
      { label: 'Designation', value: UNFILLED },
      { label: 'Department', value: 'Stores' },
    ]);
  });

  it('previews a known blank with a sample and an unknown one with its name', () => {
    expect(previewValue('employee_name')).toBe('Asha Verma');
    expect(previewValue('notice_period')).toBe('[Notice period]');

    const [filled] = fillPages(
      [page({ body: '{{employee_name}} — {{notice_period}}' })],
      {},
      previewValue,
    );
    expect(filled?.paragraphs).toEqual(['Asha Verma — [Notice period]']);
  });
});

describe('the values taken from an employee record', () => {
  const recipient: LetterRecipient = {
    id: 'u1',
    name: 'Asha Verma',
    employeeCode: 'LTR1001',
    email: 'asha@example.com',
    phone: null,
    department: 'Stores',
    joiningDate: '2026-04-01',
    status: 'approved',
    address: { full: '22 Lake View', district: null, state: 'Karnataka' },
    monthlySalary: '26000.00',
    allowance: '1500.00',
  };
  const context = {
    companyName: 'Letter Works',
    signatoryName: 'Ravi',
    issueDate: '03-10-2026',
  };
  const format = { money: (v: string) => `Rs ${v}`, date: (v: string) => `on ${v}` };

  it('fills each known blank from the record', () => {
    expect(recipientValues(recipient, context, format)).toMatchObject({
      employee_name: 'Asha Verma',
      employee_code: 'LTR1001',
      department: 'Stores',
      joining_date: 'on 2026-04-01',
      monthly_salary: 'Rs 26000.00',
      // Twelve months of the monthly figure, and nothing cleverer.
      annual_salary: 'Rs 312000.00',
      // A part that was never entered leaves no gap and no dangling comma.
      employee_address: '22 Lake View, Karnataka',
      company_name: 'Letter Works',
      issue_date: '03-10-2026',
      signatory_name: 'Ravi',
    });
  });

  /**
   * NULL IS NOT ZERO, the same rule the payroll screens hold (§5.5). A salary that was
   * never set must reach the letter as a gap to fill in, not as "₹0.00 per month".
   */
  it('leaves an unset salary EMPTY rather than printing zero', () => {
    const values = recipientValues({ ...recipient, monthlySalary: null }, context, format);
    expect(values.monthly_salary).toBe('');
    expect(values.annual_salary).toBe('');
    expect(fillText('Salary: {{monthly_salary}}', values)).toBe(`Salary: ${UNFILLED}`);
  });

  it('leaves what is not on record empty, never a dash', () => {
    const values = recipientValues(
      { ...recipient, phone: null, joiningDate: null, department: null, employeeCode: null },
      context,
      format,
    );
    expect(values.employee_phone).toBe('');
    expect(values.joining_date).toBe('');
    expect(values.department).toBe('');
    expect(values.employee_code).toBe('');
  });
});

describe('the letterhead taken from the profile', () => {
  const profile: LetterProfile = {
    company: {
      name: 'Letter Works',
      logoUrl: null,
      gstin: '29ABCDE1234F1Z5',
      address: {
        line1: '14 Residency Road',
        line2: null,
        city: 'Bengaluru',
        state: 'Karnataka',
        pincode: '560025',
        country: 'IN',
      },
    },
    owner: { name: 'Ravi Sharma', email: 'ravi@example.com', phone: null },
  };

  it('lays the address out the way it is written on an envelope', () => {
    const letterhead = letterheadFromProfile(profile);
    expect(letterhead.companyName).toBe('Letter Works');
    // No empty second line, and no "IN" on the end.
    expect(letterhead.address).toBe('14 Residency Road\nBengaluru, Karnataka 560025');
    expect(letterhead.registration).toBe('GSTIN 29ABCDE1234F1Z5');
    expect(letterhead.email).toBe('ravi@example.com');
    expect(letterhead.phone).toBe('');
  });

  it('copes with a company that never entered an address', () => {
    const letterhead = letterheadFromProfile({
      ...profile,
      company: {
        ...profile.company,
        gstin: null,
        address: {
          line1: null,
          line2: null,
          city: null,
          state: null,
          pincode: null,
          country: 'IN',
        },
      },
    });
    expect(letterhead.address).toBe('');
    expect(letterhead.registration).toBe('');
  });
});

/**
 * A saved letter is edited as plain text in a box and stored as paragraphs. The two
 * conversions have to undo each other exactly, or opening a letter and saving it again
 * without touching it would move its lines.
 */
describe('a page as text to edit, and back', () => {
  it('starts a paragraph at a blank line and keeps single line breaks inside one', () => {
    expect(paragraphsOf('Dear Rohit,\n\n1. Compensation\nYour salary is 18,000.')).toEqual([
      'Dear Rohit,',
      '1. Compensation\nYour salary is 18,000.',
    ]);
  });

  it('ignores the stray blank lines and spaces a text box collects', () => {
    expect(paragraphsOf('\n\n  One  \n   \n\n\nTwo\n\n')).toEqual(['One', 'Two']);
    expect(paragraphsOf('   ')).toEqual([]);
  });

  it('round-trips: text made from paragraphs divides back into the same paragraphs', () => {
    for (const kind of ['offer', 'leaving'] as const) {
      for (const filled of fillPages(defaultPages(kind), {}, previewValue)) {
        expect(paragraphsOf(textOf(filled.paragraphs))).toEqual(filled.paragraphs);
      }
    }
  });
});

describe('who a design is previewed for', () => {
  const profile: LetterProfile = {
    company: {
      name: 'Anoop PVT LTD',
      logoUrl: null,
      gstin: null,
      address: {
        line1: null,
        line2: null,
        city: null,
        state: null,
        pincode: null,
        country: 'IN',
      },
    },
    owner: {
      name: 'Anoop Kumar',
      email: 'anoop@example.com',
      phone: null,
      employeeCode: 'EMP1000',
    },
  };
  const context = { companyName: 'Anoop PVT LTD', signatoryName: 'Anoop Kumar' };

  /**
   * The preview used to be addressed to an invented "Asha Verma" — a stranger's name on
   * the owner's own letter. It is drawn for the owner now, who is the one real person
   * the console always has.
   */
  it('uses the owner, not an invented person', () => {
    const [filled] = fillPages(
      [
        page({
          body: 'Dear {{employee_name}} ({{employee_code}}), write to {{employee_email}}.',
        }),
      ],
      previewValues(profile, context),
      previewValue,
    );
    expect(filled?.paragraphs).toEqual([
      'Dear Anoop Kumar (EMP1000), write to anoop@example.com.',
    ]);
  });

  it('falls back to a sample for what the owner has not entered, never a gap', () => {
    // No phone on the profile, and department is not on the profile at all. A preview
    // with ruled gaps in it reads as a broken letter, so both get their samples.
    const [filled] = fillPages(
      [page({ body: '{{employee_phone}} / {{department}} / {{designation}}' })],
      previewValues(profile, context),
      previewValue,
    );
    expect(filled?.paragraphs).toEqual(['98765 43210 / Operations / [Designation]']);
  });
});

describe('the letter an owner starts from', () => {
  /**
   * The starting letter is submitted as it stands by anybody who just presses Submit, so
   * it has to be something the server will accept.
   */
  it.each(['offer', 'leaving'] as const)('is a valid %s letter as written', (kind) => {
    const parsed = LetterTemplateRequest.safeParse({
      design: 1,
      letterhead: {
        companyName: 'Letter Works',
        address: '',
        phone: '',
        email: '',
        website: '',
        registration: '',
      },
      pages: defaultPages(kind),
    });
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
  });

  /**
   * The offer is signed by the company on the page that makes it, and accepted by the
   * employee on the page that ends it. The terms between them are signed by neither.
   */
  it('has the company sign the offer and the employee sign the acceptance', () => {
    expect(defaultPages('offer').map((p) => p.signer)).toEqual(['owner', 'none', 'employee']);
  });

  /** WHICH PAGE HOLDS WHAT is the format: the offer, the terms, the undertaking. */
  it('divides the offer letter into its three headed pages', () => {
    const [offer, terms, undertaking] = defaultPages('offer');
    expect(defaultPages('offer')).toHaveLength(3);

    expect(offer?.heading).toBe('Offer of Employment');
    expect(offer?.body).toContain('Dear {{employee_name}},');

    expect(terms?.heading).toBe('Terms of Employment');
    expect(terms?.body.startsWith('1. Compensation')).toBe(true);
    expect(terms?.body).toContain('7. Salary Appraisal');

    expect(undertaking?.heading).toBe('Confidentiality and Non-Disclosure');
    // Named by the blanks, not by any one company or person: this is what EVERY company
    // starts from, and it is issued to women as well as men.
    expect(undertaking?.body).toContain('{{employee_name}} agrees');
    expect(undertaking?.body).toContain('{{company_name}}');
    expect(undertaking?.body).not.toMatch(/\b(he|him|his)\b/i);
    expect(undertaking?.body).toContain('accept this offer of employment');
  });

  /**
   * The particulars are a table of fields on the offer page — and RESPONSIBILITY is one
   * of them, beside the designation it explains.
   */
  it('lists the particulars of the appointment as fields, responsibility among them', () => {
    expect(defaultPages('offer')[0]?.fields).toEqual([
      { label: 'Designation', value: '{{designation}}' },
      { label: 'Responsibility', value: '{{responsibility}}' },
      { label: 'Department', value: '{{department}}' },
      { label: 'Date of joining', value: '{{joining_date}}' },
      { label: 'Monthly salary', value: '{{monthly_salary}}' },
    ]);
  });

  it('numbers the terms from 1 to 7, in order', () => {
    const terms = defaultPages('offer')[1]?.body ?? '';
    const titles = [...terms.matchAll(/^(\d)\. ([A-Z][^\n]*)$/gm)].map(
      (match) => `${match[1]}. ${match[2]}`,
    );
    expect(titles).toEqual([
      '1. Compensation',
      '2. Working Hours',
      '3. Probation Period',
      '4. Terms & Conditions',
      '5. Official Holiday List',
      '6. Leave & Holiday Policy',
      '7. Salary Appraisal',
    ]);
  });

  it('asks only for what a record cannot know', () => {
    // Name, department, joining date and salary come from the record. These do not.
    expect(blanksToAsk(defaultPages('offer'))).toEqual([
      'designation',
      'responsibility',
      'work_start_time',
      'work_end_time',
      'working_days',
      'probation_period',
      'notice_period',
    ]);
    expect(blanksToAsk(defaultPages('leaving'))).toEqual(['designation', 'last_working_day']);
  });
});

/**
 * How tightly a page is set so that it stays on one sheet.
 *
 * A page that runs over continues on a second sheet with no letterhead, and nothing on
 * screen says so until it is printed. So a full page is set smaller, and one that cannot
 * be made to fit is reported — both decided from the text, so the preview and the
 * printout cannot disagree.
 */
describe('fitting a page onto one sheet', () => {
  const filled = (body: string, signer: LetterPage['signer'] = 'none') => {
    const [only] = fillPages([page({ body, signer })], {});
    // One page in, one page out — said with a throw rather than a `!`, so a change to
    // fillPages that broke it would fail here by name instead of as an undefined later.
    if (!only) throw new Error('fillPages returned no page');
    return only;
  };
  const lines = (count: number) =>
    Array.from({ length: count }, (_, i) => `Line ${i + 1}`).join('\n');

  it('leaves a short page at the comfortable size', () => {
    expect(pageFit(filled('Dear Asha,\n\nWelcome.'))).toBe('normal');
    expect(pageFit(filled(lines(25)))).toBe('normal');
  });

  it('sets a fuller page tighter, in two steps, before giving up', () => {
    expect(pageFit(filled(lines(38)))).toBe('compact');
    expect(pageFit(filled(lines(45)))).toBe('dense');
    expect(pageFit(filled(lines(60)))).toBe('overflow');
  });

  it('counts a long line as the several lines it wraps to', () => {
    // Ten lines by the count of line breaks, about forty once they are wrapped.
    const long = Array.from({ length: 10 }, () => 'word '.repeat(70)).join('\n');
    expect(pageFit(filled(long))).not.toBe('normal');
  });

  it('leaves room for the signatures on a page that carries them', () => {
    // The same text fits at the normal size unsigned, and has to tighten once signed.
    expect(pageFit(filled(lines(28)))).toBe('normal');
    expect(pageFit(filled(lines(28), 'both'))).toBe('compact');
  });

  /**
   * The standard letters must fit as written — they are what an owner who has changed
   * nothing prints.
   */
  it('fits every page of the standard letters on its sheet', () => {
    for (const kind of ['offer', 'leaving'] as const) {
      const fits = fillPages(defaultPages(kind), {}, previewValue).map(pageFit);
      expect(fits, kind).not.toContain('overflow');
    }
  });
});

/**
 * The one piece of emphasis a letter gets, inferred from how it is already written.
 *
 * Both directions matter. Miss a title and an appointment letter is a wall of text;
 * over-match and an ordinary numbered clause, or somebody's address, is printed in bold.
 */
describe('the line of a paragraph set in bold', () => {
  it('bolds a numbered title that has its text under it', () => {
    expect(leadLine('3. Working Hours\nYour working hours will be from 9 to 6.')).toEqual({
      title: '3. Working Hours',
      rest: 'Your working hours will be from 9 to 6.',
    });
    // Two-digit sections too — the letter runs to ten.
    expect(leadLine('10. Acceptance by Employee\nI accept.')?.title).toBe(
      '10. Acceptance by Employee',
    );
  });

  it('always bolds a subject line', () => {
    expect(leadLine('Subject: Appointment for the Position of Web Developer')).toEqual({
      title: 'Subject: Appointment for the Position of Web Developer',
      rest: '',
    });
  });

  it('leaves a numbered CLAUSE alone — a sentence that is its own paragraph', () => {
    // No text under it in the same paragraph, so it is a clause and not a title.
    expect(leadLine('2. Either party may end this employment by giving notice.')).toBeNull();
  });

  it('leaves ordinary paragraphs alone', () => {
    expect(leadLine('Dear Rohit Kumar,')).toBeNull();
    // An address block: a short first line with more under it, but not numbered.
    expect(leadLine('To,\nRohit Kumar\nMal Pahari Road, Pakur')).toBeNull();
    expect(leadLine('We look forward to having you on our team.')).toBeNull();
  });

  it('will not bold a whole sentence that merely starts with a number', () => {
    const long =
      '1. Working hours and weekly offs will be as per the rules of the company, and your ' +
      'attendance will be recorded.\nSecond line.';
    expect(leadLine(long)).toBeNull();
  });

  it('bolds the seven section titles of the standard terms, and nothing else', () => {
    const bold = fillPages(defaultPages('offer'), {})
      .flatMap((p) => p.paragraphs)
      .map((paragraph) => leadLine(paragraph)?.title)
      .filter((title): title is string => title !== undefined);
    expect(bold).toEqual([
      '1. Compensation',
      '2. Working Hours',
      '3. Probation Period',
      '4. Terms & Conditions',
      '5. Official Holiday List',
      '6. Leave & Holiday Policy',
      '7. Salary Appraisal',
    ]);
  });
});

/**
 * Making the paper around a scanned signature transparent.
 *
 * Tested on the raw RGBA bytes, which is all the function touches — no canvas needed.
 */
describe('clearing the paper from a signature or stamp', () => {
  const pixels = (...rgba: number[][]) => new Uint8ClampedArray(rgba.flat());
  const alphaOf = (data: Uint8ClampedArray, index: number) => data[index * 4 + 3];

  it('makes white paper transparent and leaves dark ink alone', () => {
    const data = pixels([255, 255, 255, 255], [20, 20, 30, 255]);
    clearPaper(data);
    expect(alphaOf(data, 0)).toBe(0);
    expect(alphaOf(data, 1)).toBe(255);
  });

  /**
   * WHY THE DARKEST CHANNEL DECIDES. Blue ballpoint and red stamp ink are each bright in
   * one channel, so an average would call both of them paper and erase the signature.
   */
  it('keeps blue pen and red stamp ink, which an average would erase', () => {
    const data = pixels([40, 60, 235, 255], [230, 40, 50, 255]);
    clearPaper(data);
    expect(alphaOf(data, 0)).toBe(255);
    expect(alphaOf(data, 1)).toBe(255);
  });

  it('fades the soft edge of a stroke rather than cutting it', () => {
    const data = pixels([208, 208, 208, 255]);
    clearPaper(data);
    const alpha = alphaOf(data, 0) ?? 0;
    expect(alpha).toBeGreaterThan(0);
    expect(alpha).toBeLessThan(255);
  });

  it('leaves an image that already has transparency exactly as it is', () => {
    // Somebody prepared this one deliberately; its white parts may be the design.
    const data = pixels([255, 255, 255, 255], [255, 255, 255, 0]);
    clearPaper(data);
    expect(alphaOf(data, 0)).toBe(255);
    expect(alphaOf(data, 1)).toBe(0);
  });
});
