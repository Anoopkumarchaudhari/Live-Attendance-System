/**
 * Offer letters and leaving letters (0029).
 *
 * The letter itself is drawn and printed by the browser, so what the server owns — and
 * what is pinned here — is narrower than the feature looks:
 *
 *   - the WORDING is stored per company and per kind, and one kind never overwrites the
 *     other
 *   - the DESIGN is one of ten and cannot be an eleventh
 *   - the SIGNATURE AND STAMP are verified keys, not trusted ones, and belong to the owner
 *     alone — at the route and, underneath it, at the policy
 *   - the RECORD a letter is filled from is this company's employee and nobody else's
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

let h: Harness;

const PASSWORD = 'a-sufficiently-long-password';

interface Owner {
  companyId: string;
  ownerId: string;
  token: string;
}

let alpha: Owner;
let beta: Owner;

async function signUpOwner(companyName: string, email: string): Promise<Owner> {
  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName,
      ownerName: 'Ravi Sharma',
      email,
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  expect(details.statusCode, details.body).toBe(201);

  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email, purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: { email, purpose: 'signup', code: latestOtpFor(h, email) },
  });
  const complete = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken: details.json().onboardingToken },
  });
  expect(complete.statusCode, complete.body).toBe(201);

  const { rows } = await h.superuser.query(
    `SELECT c.id AS company_id, u.id AS user_id
       FROM companies c JOIN users u ON u.company_id = c.id
      WHERE c.name = $1 AND u.role = 'owner'`,
    [companyName],
  );
  return {
    companyId: rows[0].company_id as string,
    ownerId: rows[0].user_id as string,
    token: complete.json().accessToken as string,
  };
}

beforeAll(async () => {
  h = await startHarness();
  alpha = await signUpOwner('Letter Works', 'owner@letters.test');
  beta = await signUpOwner('Other Works', 'owner@other-letters.test');
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

const as = (owner: Owner) => ({ authorization: `Bearer ${owner.token}` });

const LETTERHEAD = {
  companyName: 'Letter Works Pvt Ltd',
  address: '14 Residency Road\nBengaluru 560025',
  phone: '+91 80 1234 5678',
  email: 'hr@letters.test',
  website: '',
  registration: 'GSTIN 29ABCDE1234F1Z5',
};

const template = (overrides: Record<string, unknown> = {}) => ({
  design: 3,
  letterhead: LETTERHEAD,
  pages: [
    {
      heading: 'Offer of employment',
      body: 'Dear {{employee_name}},\n\nWe are pleased to offer you the position of {{designation}}.',
      signer: 'owner',
      fields: [{ label: 'Date of joining', value: '{{joining_date}}' }],
    },
    { heading: 'Acceptance', body: 'I accept the offer.', signer: 'employee', fields: [] },
  ],
  ...overrides,
});

const read = (owner: Owner, kind: string) =>
  h.inject({ method: 'GET', url: `/api/owner/letters/${kind}`, headers: as(owner) });

const save = (owner: Owner, kind: string, payload: unknown) =>
  h.inject({
    method: 'PUT',
    url: `/api/owner/letters/${kind}`,
    headers: as(owner),
    payload: payload as Record<string, unknown>,
  });

const audit = async (owner: Owner, action: string) => {
  const res = await h.inject({
    method: 'GET',
    url: `/api/owner/audit?action=${action}`,
    headers: as(owner),
  });
  return res.json().entries as {
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
  }[];
};

describe('the wording of a letter', () => {
  it('is null until the owner has designed one', async () => {
    const res = await read(alpha, 'offer');
    expect(res.statusCode, res.body).toBe(200);
    // NULL, not an empty template: the screen offers "Design" for null and "Show design"
    // for anything else, so an empty object here would hide the only button that works.
    expect(res.json().template).toBeNull();
    expect(res.json().signing).toEqual({
      signatureUrl: null,
      stampUrl: null,
      signatoryName: null,
      signatoryTitle: null,
    });
  });

  it('refuses a design for a letter with no wording under it', async () => {
    const res = await h.inject({
      method: 'PUT',
      url: '/api/owner/letters/offer/design',
      headers: as(alpha),
      payload: { design: 4 },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('LETTER_NOT_DESIGNED');
  });

  it('saves the pages, the letterhead and the chosen design, and reads them back', async () => {
    const res = await save(alpha, 'offer', template());
    expect(res.statusCode, res.body).toBe(200);

    const stored = (await read(alpha, 'offer')).json().template;
    expect(stored.design).toBe(3);
    expect(stored.letterhead).toEqual(LETTERHEAD);
    expect(stored.pages).toHaveLength(2);
    expect(stored.pages[0].signer).toBe('owner');
    expect(stored.pages[1].signer).toBe('employee');
    expect(stored.pages[0].fields).toEqual([
      { label: 'Date of joining', value: '{{joining_date}}' },
    ]);

    expect(await audit(alpha, 'letter.template.create')).toHaveLength(1);
  });

  it('replaces the wording on a second save rather than adding a second template', async () => {
    const res = await save(
      alpha,
      'offer',
      template({
        pages: [{ heading: 'Offer', body: 'Shorter.', signer: 'both', fields: [] }],
      }),
    );
    expect(res.statusCode, res.body).toBe(200);

    const stored = (await read(alpha, 'offer')).json().template;
    expect(stored.pages).toHaveLength(1);
    expect(stored.pages[0].signer).toBe('both');

    const { rows } = await h.superuser.query(
      `SELECT count(*)::int AS n FROM letter_templates WHERE company_id = $1 AND kind = 'offer'`,
      [alpha.companyId],
    );
    expect(rows[0].n).toBe(1);

    // A second save is an UPDATE in the history, and the wording itself stays out of it:
    // the log is append-only, and a page of text in every entry could never be removed.
    const updates = await audit(alpha, 'letter.template.update');
    expect(updates).toHaveLength(1);
    expect(updates[0]?.after).toEqual({ kind: 'offer', design: 3, pages: 1 });
  });

  it('keeps the offer letter and the leaving letter apart', async () => {
    expect((await read(alpha, 'leaving')).json().template).toBeNull();

    const res = await save(
      alpha,
      'leaving',
      template({
        design: 7,
        pages: [
          { heading: 'Relieving letter', body: 'Relieved.', signer: 'owner', fields: [] },
        ],
      }),
    );
    expect(res.statusCode, res.body).toBe(200);

    expect((await read(alpha, 'leaving')).json().template.design).toBe(7);
    // The offer letter is exactly as it was left.
    const offer = (await read(alpha, 'offer')).json().template;
    expect(offer.design).toBe(3);
    expect(offer.pages[0].heading).toBe('Offer');
  });

  it('changes the design without touching the wording', async () => {
    const res = await h.inject({
      method: 'PUT',
      url: '/api/owner/letters/offer/design',
      headers: as(alpha),
      payload: { design: 9 },
    });
    expect(res.statusCode, res.body).toBe(200);

    const stored = (await read(alpha, 'offer')).json().template;
    expect(stored.design).toBe(9);
    expect(stored.pages[0].heading).toBe('Offer');

    const entries = await audit(alpha, 'letter.design.set');
    expect(entries[0]?.before).toMatchObject({ design: 3 });
    expect(entries[0]?.after).toMatchObject({ design: 9 });
  });

  /**
   * TEN DESIGNS, FIXED. A company chooses one; it cannot name one that does not exist,
   * and the database refuses it too if a route ever stops checking.
   */
  it('accepts only the ten designs that exist', async () => {
    expect((await save(alpha, 'offer', template({ design: 11 }))).statusCode).toBe(400);
    expect((await save(alpha, 'offer', template({ design: 0 }))).statusCode).toBe(400);

    const gallery = await h.inject({
      method: 'PUT',
      url: '/api/owner/letters/offer/design',
      headers: as(alpha),
      payload: { design: 11 },
    });
    expect(gallery.statusCode).toBe(400);

    await expect(
      h.superuser.query(
        `UPDATE letter_templates SET design = 11 WHERE company_id = $1 AND kind = 'offer'`,
        [alpha.companyId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('rejects a letter with no pages, an empty page, or an unknown signer', async () => {
    expect((await save(alpha, 'offer', template({ pages: [] }))).statusCode).toBe(400);
    expect(
      (
        await save(
          alpha,
          'offer',
          template({ pages: [{ heading: '', body: '   ', signer: 'owner', fields: [] }] }),
        )
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await save(
          alpha,
          'offer',
          template({ pages: [{ heading: 'x', body: '', signer: 'manager', fields: [] }] }),
        )
      ).statusCode,
    ).toBe(400);
  });

  it('knows two kinds of letter and no others', async () => {
    expect((await read(alpha, 'warning')).statusCode).toBe(400);
    expect((await save(alpha, 'warning', template())).statusCode).toBe(400);
  });

  it("never shows one company another company's letter", async () => {
    expect((await read(beta, 'offer')).json().template).toBeNull();
  });
});

/**
 * The owner's signature and the company stamp.
 *
 * Uploaded through the same three-step pipeline as the logo — presigned URL, direct PUT,
 * then the key — so the properties worth asserting are the logo's: the server generated
 * the key, and it verifies the key that comes back before anything points at it.
 */
describe('the signature and the stamp', () => {
  async function issueKey(owner: Owner): Promise<string> {
    const res = await h.inject({
      method: 'POST',
      url: '/api/attendance/upload-url',
      headers: as(owner),
      payload: { purpose: 'letter', contentLength: 30_000 },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().photoKey as string;
  }

  const sign = (owner: Owner, payload: Record<string, unknown>) =>
    h.inject({
      method: 'PUT',
      url: '/api/owner/letters/signing',
      headers: as(owner),
      payload,
    });

  async function storedRow(owner: Owner) {
    const { rows } = await h.superuser.query(
      `SELECT signature_key, stamp_key, signatory_name, signatory_title
         FROM letter_signing WHERE company_id = $1`,
      [owner.companyId],
    );
    return rows[0];
  }

  it('keys a letter image under its own prefix, as a PNG, inside this company', async () => {
    const key = await issueKey(alpha);
    expect(key).toMatch(/^letters\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.png$/);
    expect(key.startsWith(`letters/${alpha.companyId}/`)).toBe(true);
  });

  it('saves a signature, a stamp and the name printed under them', async () => {
    const signatureKey = await issueKey(alpha);
    const stampKey = await issueKey(alpha);

    const res = await sign(alpha, {
      signatureKey,
      stampKey,
      signatoryName: 'Ravi Sharma',
      signatoryTitle: 'Director',
    });
    expect(res.statusCode, res.body).toBe(200);

    // SIGNED LINKS, never the keys: the bucket is private.
    const { signing } = res.json();
    expect(signing.signatureUrl).toContain('X-Amz-Signature');
    expect(signing.stampUrl).toContain('X-Amz-Signature');
    expect(signing.signatoryName).toBe('Ravi Sharma');

    expect(await storedRow(alpha)).toEqual({
      signature_key: signatureKey,
      stamp_key: stampKey,
      signatory_name: 'Ravi Sharma',
      signatory_title: 'Director',
    });

    // And both kinds of letter read the same row.
    for (const kind of ['offer', 'leaving']) {
      const shown = (await read(alpha, kind)).json().signing;
      expect(shown.signatureUrl).toContain('X-Amz-Signature');
      expect(shown.signatoryTitle).toBe('Director');
    }
  });

  it('leaves a column alone when its key is absent, and clears it when sent null', async () => {
    const before = await storedRow(alpha);

    // Only the title is sent. The signature and the stamp must survive it.
    expect((await sign(alpha, { signatoryTitle: 'Managing Director' })).statusCode).toBe(200);
    expect(await storedRow(alpha)).toEqual({
      ...before,
      signatory_title: 'Managing Director',
    });

    // `null` is the only way a stamp can ever be taken off again.
    const cleared = await sign(alpha, { stampKey: null });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(cleared.json().signing.stampUrl).toBeNull();
    expect(await storedRow(alpha)).toMatchObject({
      signature_key: before.signature_key,
      stamp_key: null,
    });

    const entries = await audit(alpha, 'letter.signing.update');
    expect(entries[0]?.after).toEqual({ stampKey: null });
  });

  it('rejects a body with nothing in it', async () => {
    const res = await sign(alpha, {});
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('NOTHING_TO_UPDATE');
  });

  /**
   * THE KEY IS VERIFIED, NOT TRUSTED. Without this an owner could print another company's
   * stamp on their own letters simply by sending its key.
   */
  it("refuses another company's key, and changes nothing", async () => {
    const before = await storedRow(alpha);
    const foreign = await issueKey(beta);

    const res = await sign(alpha, { stampKey: foreign });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('BAD_PHOTO_KEY');
    expect(await storedRow(alpha)).toEqual(before);
  });

  it('refuses a key of another kind, even one that is this company’s own', async () => {
    const before = await storedRow(alpha);

    for (const wrongKind of [
      `logos/${alpha.companyId}/${randomUUID()}.png`,
      `profiles/${alpha.companyId}/${alpha.ownerId}/${randomUUID()}.jpg`,
    ]) {
      const res = await sign(alpha, { signatureKey: wrongKind });
      expect(res.statusCode, wrongKind).toBe(400);
      expect(res.json().error.code).toBe('BAD_PHOTO_KEY');
    }
    expect(await storedRow(alpha)).toEqual(before);
  });

  /**
   * THE POLICY, asked directly — the layer that holds if a route guard is ever wrong.
   *
   * The signing row points at an image of the owner's signature. A member of staff able
   * to fetch it has what they need to produce a letter the company never wrote, so staff
   * may not see the row at all, and no other company may either. A delegate's VIEWER role
   * may read it since 0038 — the owner decides, screen by screen, who sees the letters —
   * but never writes it: a delegate's change runs as the owner, through the route guard.
   */
  it('shows the signing row to the owner and a delegate, writable by the owner alone', async () => {
    const visibleTo = async (companyId: string, role: string) => {
      const client = await h.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `SELECT set_config('app.company_id', $1, true),
                  set_config('app.user_id', $2, true),
                  set_config('app.role', $3, true)`,
          [companyId, alpha.ownerId, role],
        );
        const signing = await client.query(`SELECT count(*)::int AS n FROM letter_signing`);
        const templates = await client.query(
          `SELECT count(*)::int AS n FROM letter_templates`,
        );
        // A no-op write: how many rows this role's policy lets it touch.
        const touched = await client.query(
          `UPDATE letter_signing SET company_id = company_id`,
        );
        return {
          signing: signing.rows[0].n as number,
          templates: templates.rows[0].n as number,
          writable: touched.rowCount ?? 0,
        };
      } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
      }
    };

    const none = { signing: 0, templates: 0, writable: 0 };
    expect(await visibleTo(alpha.companyId, 'owner')).toEqual({
      signing: 1,
      templates: 2,
      writable: 1,
    });
    expect(await visibleTo(alpha.companyId, 'viewer')).toEqual({
      signing: 1,
      templates: 2,
      writable: 0,
    });
    expect(await visibleTo(alpha.companyId, 'employee')).toEqual(none);
    expect(await visibleTo(beta.companyId, 'owner')).toEqual(none);
  });
});

describe('the record a letter is filled from', () => {
  async function addEmployee(
    owner: Owner,
    input: { name: string; email: string; status?: string; code: string },
  ): Promise<string> {
    const { rows } = await h.superuser.query(
      `INSERT INTO users
         (company_id, role, status, name, email, password_hash, employee_code, department,
          joining_date, phone, address_full, address_district, address_state)
       VALUES ($1, 'employee', $2, $3, $4, 'x', $5, 'Stores', '2026-04-01', '9876543210',
               '22 Lake View', 'Mysuru', 'Karnataka')
       RETURNING id`,
      [owner.companyId, input.status ?? 'approved', input.name, input.email, input.code],
    );
    return rows[0].id as string;
  }

  const recipient = (owner: Owner, id: string) =>
    h.inject({
      method: 'GET',
      url: `/api/owner/letters/recipients/${id}`,
      headers: as(owner),
    });

  it('returns the employee, their address and the salary in force', async () => {
    const id = await addEmployee(alpha, {
      name: 'Asha Verma',
      email: 'asha@letters.test',
      code: 'LTR1001',
    });
    await h.superuser.query(
      `INSERT INTO compensation (company_id, user_id, monthly_salary, allowance, effective_from)
       VALUES ($1, $2, 20000, 500, '2026-04-01'), ($1, $2, 26000, 1500, '2026-06-01')`,
      [alpha.companyId, id],
    );

    const res = await recipient(alpha, id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().recipient).toMatchObject({
      id,
      name: 'Asha Verma',
      employeeCode: 'LTR1001',
      email: 'asha@letters.test',
      department: 'Stores',
      joiningDate: '2026-04-01',
      address: { full: '22 Lake View', district: 'Mysuru', state: 'Karnataka' },
      // The LATER row: a letter quotes what the person is paid now, not at joining.
      monthlySalary: '26000.00',
      allowance: '1500.00',
    });
  });

  it('leaves the salary null when none was ever set, rather than printing zero', async () => {
    const id = await addEmployee(alpha, {
      name: 'No Salary Yet',
      email: 'nosalary@letters.test',
      code: 'LTR1002',
    });
    const res = await recipient(alpha, id);
    expect(res.json().recipient.monthlySalary).toBeNull();
  });

  it('refuses somebody who is not on the roster — pending, or not there at all', async () => {
    const pending = await addEmployee(alpha, {
      name: 'Still Pending',
      email: 'pending@letters.test',
      status: 'pending',
      code: 'LTR1003',
    });
    expect((await recipient(alpha, pending)).statusCode).toBe(404);
    expect((await recipient(alpha, randomUUID())).statusCode).toBe(404);
    expect((await recipient(alpha, 'not-a-uuid')).statusCode).toBe(400);
  });

  it("refuses another company's employee", async () => {
    const theirs = await addEmployee(beta, {
      name: 'Beta Person',
      email: 'person@other-letters.test',
      code: 'OTH1001',
    });
    // 404, not 403: RLS returns no row, so to this owner the person does not exist.
    expect((await recipient(alpha, theirs)).statusCode).toBe(404);
    expect((await recipient(beta, theirs)).statusCode).toBe(200);
  });
});

describe('who may reach the letter routes', () => {
  it('refuses a request with no session', async () => {
    expect(
      (await h.inject({ method: 'GET', url: '/api/owner/letters/offer' })).statusCode,
    ).toBe(401);
    expect(
      (
        await h.inject({
          method: 'PUT',
          url: '/api/owner/letters/offer',
          payload: template(),
        })
      ).statusCode,
    ).toBe(401);
  });
});

/**
 * Saved letters (0030) — the letters a company has actually issued.
 *
 * The property that matters is that a saved letter is A COPY: what was written for one
 * person on one day, unchanged by anything that happens to the template or to their record
 * afterwards. Beside that, the usual two — it is this company's and nobody else's, and the
 * owner's and nobody else's.
 */
describe('saving a letter made for an employee', () => {
  async function addEmployee(owner: Owner, name: string, email: string, code: string) {
    const { rows } = await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash, employee_code)
       VALUES ($1, 'employee', 'approved', $2, $3, 'x', $4) RETURNING id`,
      [owner.companyId, name, email, code],
    );
    return rows[0].id as string;
  }

  /** A finished letter, as the browser sends it: blanks already filled. */
  const finished = (employeeId: string, overrides: Record<string, unknown> = {}) => ({
    employeeId,
    design: 5,
    letterhead: LETTERHEAD,
    pages: [
      {
        heading: 'Offer of Employment',
        paragraphs: [
          'Dear Rohit Kumar,',
          'We are pleased to offer you the position of Web Developer.',
        ],
        fields: [
          { label: 'Designation', value: 'Web Developer' },
          { label: 'Monthly salary', value: '₹18,000.00' },
        ],
        signer: 'owner',
      },
      { heading: 'Acceptance', paragraphs: ['I accept.'], fields: [], signer: 'employee' },
    ],
    signatoryName: 'Ravi Sharma',
    signatoryTitle: 'Director',
    ...overrides,
  });

  const saveLetter = (owner: Owner, kind: string, payload: Record<string, unknown>) =>
    h.inject({
      method: 'POST',
      url: `/api/owner/letters/${kind}/saved`,
      headers: as(owner),
      payload,
    });

  const list = async (owner: Owner, kind: string) => {
    const res = await h.inject({
      method: 'GET',
      url: `/api/owner/letters/${kind}/saved`,
      headers: as(owner),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().letters as {
      id: string;
      employeeId: string;
      employeeName: string;
      employeeCode: string | null;
      design: number;
      savedAt: string;
    }[];
  };

  const open = (owner: Owner, kind: string, id: string) =>
    h.inject({
      method: 'GET',
      url: `/api/owner/letters/${kind}/saved/${id}`,
      headers: as(owner),
    });

  it('saves the finished letter and reads it back exactly as it was sent', async () => {
    const rohit = await addEmployee(alpha, 'Rohit Kumar', 'rohit@letters.test', 'SAV1001');

    const res = await saveLetter(alpha, 'offer', finished(rohit));
    expect(res.statusCode, res.body).toBe(201);
    const { id } = res.json().letter as { id: string };

    const letter = (await open(alpha, 'offer', id)).json().letter;
    expect(letter).toMatchObject({
      id,
      employeeId: rohit,
      employeeName: 'Rohit Kumar',
      employeeCode: 'SAV1001',
      design: 5,
      letterhead: LETTERHEAD,
      signatoryName: 'Ravi Sharma',
      signatoryTitle: 'Director',
    });
    // The pages come back FILLED — a saved letter holds the words, not the blanks.
    expect(letter.pages).toHaveLength(2);
    expect(letter.pages[0].paragraphs[0]).toBe('Dear Rohit Kumar,');
    expect(letter.pages[0].fields[1]).toEqual({
      label: 'Monthly salary',
      value: '₹18,000.00',
    });
    expect(letter.pages[1].signer).toBe('employee');
  });

  /**
   * THE POINT OF SAVING. Rewording the template, redesigning it and renaming the
   * employee all change the NEXT letter. None of them may reach back into this one.
   */
  it('keeps a saved letter as it was when the template and the record change', async () => {
    const priya = await addEmployee(alpha, 'Priya Menon', 'priya@letters.test', 'SAV1002');
    const res = await saveLetter(
      alpha,
      'offer',
      finished(priya, {
        pages: [
          { heading: 'Offer', paragraphs: ['Dear Priya Menon,'], fields: [], signer: 'owner' },
        ],
      }),
    );
    const { id } = res.json().letter as { id: string };

    // The template is rewritten and put in another design...
    expect(
      (
        await save(
          alpha,
          'offer',
          template({
            design: 8,
            pages: [
              { heading: 'A different letter', body: 'New.', signer: 'none', fields: [] },
            ],
          }),
        )
      ).statusCode,
    ).toBe(200);
    // ...and the employee is renamed.
    await h.superuser.query(`UPDATE users SET name = 'Priya Nair' WHERE id = $1`, [priya]);

    const letter = (await open(alpha, 'offer', id)).json().letter;
    expect(letter.design).toBe(5);
    expect(letter.pages[0].heading).toBe('Offer');
    expect(letter.pages[0].paragraphs).toEqual(['Dear Priya Menon,']);
    // The list still says who it was WRITTEN for, under the name she had then.
    expect(letter.employeeName).toBe('Priya Menon');
  });

  it('lists saved letters newest first, without their pages, one kind at a time', async () => {
    const arjun = await addEmployee(alpha, 'Arjun Nair', 'arjun@letters.test', 'SAV1003');
    const first = (await saveLetter(alpha, 'leaving', finished(arjun))).json().letter.id;
    const second = (await saveLetter(alpha, 'leaving', finished(arjun))).json().letter.id;

    const leaving = await list(alpha, 'leaving');
    // TWO rows for the same person: a second letter does not replace the first — a
    // revised offer and the one it revised are both letters somebody may ask to see.
    expect(leaving.map((letter) => letter.id)).toEqual([second, first]);
    expect(leaving[0]).not.toHaveProperty('pages');

    // The offer letters saved above are not in the leaving list, nor these in theirs.
    const offers = await list(alpha, 'offer');
    expect(offers.map((letter) => letter.id)).not.toContain(first);
    expect(offers.length).toBeGreaterThanOrEqual(2);

    // And a letter is only found under its own kind.
    expect((await open(alpha, 'offer', first)).statusCode).toBe(404);
  });

  it('takes the name of the employee from the roster, not from the request', async () => {
    const real = await addEmployee(alpha, 'Kavya Rao', 'kavya@letters.test', 'SAV1004');
    const res = await saveLetter(alpha, 'offer', {
      ...finished(real),
      // Not a field the route reads. Whose letter it is comes from `employeeId` alone.
      employeeName: 'Somebody Else',
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().letter.employeeName).toBe('Kavya Rao');
  });

  it('refuses a letter for somebody who is not on the roster of this company', async () => {
    const theirs = await addEmployee(
      beta,
      'Beta Staff',
      'staff@other-letters.test',
      'OTH2001',
    );

    // 404, not 403: RLS returns no row, so to this owner the person does not exist.
    expect((await saveLetter(alpha, 'offer', finished(theirs))).statusCode).toBe(404);
    expect((await saveLetter(alpha, 'offer', finished(randomUUID()))).statusCode).toBe(404);
    expect((await saveLetter(alpha, 'offer', finished('not-a-uuid'))).statusCode).toBe(400);
  });

  it('refuses a letter with no pages or a design that does not exist', async () => {
    const id = await addEmployee(alpha, 'Valid Person', 'valid@letters.test', 'SAV1005');
    expect((await saveLetter(alpha, 'offer', finished(id, { pages: [] }))).statusCode).toBe(
      400,
    );
    expect((await saveLetter(alpha, 'offer', finished(id, { design: 11 }))).statusCode).toBe(
      400,
    );
    expect((await saveLetter(alpha, 'warning', finished(id))).statusCode).toBe(400);
  });

  it('deletes a saved letter, and the history says whose it was', async () => {
    const id = await addEmployee(alpha, 'Deleted Letter', 'deleted@letters.test', 'SAV1006');
    const saved = (await saveLetter(alpha, 'offer', finished(id))).json().letter.id as string;

    const res = await h.inject({
      method: 'DELETE',
      url: `/api/owner/letters/offer/saved/${saved}`,
      headers: as(alpha),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await open(alpha, 'offer', saved)).statusCode).toBe(404);
    expect((await list(alpha, 'offer')).map((letter) => letter.id)).not.toContain(saved);

    const entries = await audit(alpha, 'letter.saved.delete');
    expect(entries[0]?.before).toMatchObject({ kind: 'offer', employee: 'Deleted Letter' });

    // Deleting it twice is a 404, not a second success.
    const again = await h.inject({
      method: 'DELETE',
      url: `/api/owner/letters/offer/saved/${saved}`,
      headers: as(alpha),
    });
    expect(again.statusCode).toBe(404);
  });

  /**
   * THE AUDIT ENTRY NAMES THE PERSON AND NOT THE LETTER. The log is shown on the profile
   * and can never be edited; a salary copied into it would be there for good.
   */
  it('records the save without copying the letter into the history', async () => {
    const id = await addEmployee(alpha, 'Audited Person', 'audited@letters.test', 'SAV1007');
    await saveLetter(alpha, 'offer', finished(id));

    const entries = await audit(alpha, 'letter.saved.create');
    expect(entries[0]?.after).toEqual({ kind: 'offer', employee: 'Audited Person', pages: 2 });
    expect(JSON.stringify(entries[0])).not.toContain('18,000');
  });

  it('never shows one company the saved letters of another', async () => {
    const mine = await list(alpha, 'offer');
    expect(mine.length).toBeGreaterThan(0);

    expect(await list(beta, 'offer')).toEqual([]);
    for (const letter of mine) {
      expect((await open(beta, 'offer', letter.id)).statusCode).toBe(404);
      const del = await h.inject({
        method: 'DELETE',
        url: `/api/owner/letters/offer/saved/${letter.id}`,
        headers: as(beta),
      });
      expect(del.statusCode).toBe(404);
    }
    // Still all there for the company they belong to.
    expect((await list(alpha, 'offer')).length).toBe(mine.length);
  });

  /**
   * The policy, asked directly — a saved letter is one person's pay and address. Staff
   * never see one; a delegate's viewer role reads them (0038 — the route guard decides
   * which delegate) and deletes none.
   */
  it('shows saved letters to the owner and a delegate, and to no other role', async () => {
    const visibleTo = async (companyId: string, role: string) => {
      const client = await h.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `SELECT set_config('app.company_id', $1, true),
                  set_config('app.user_id', $2, true),
                  set_config('app.role', $3, true)`,
          [companyId, alpha.ownerId, role],
        );
        const { rows } = await client.query(`SELECT count(*)::int AS n FROM saved_letters`);
        return rows[0].n as number;
      } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
      }
    };

    expect(await visibleTo(alpha.companyId, 'owner')).toBeGreaterThan(0);
    expect(await visibleTo(alpha.companyId, 'viewer')).toBe(
      await visibleTo(alpha.companyId, 'owner'),
    );

    // Read is all the viewer role gets: its DELETE matches nothing (rolled back anyway).
    const client = await h.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.user_id', $2, true),
                set_config('app.role', 'viewer', true)`,
        [alpha.companyId, alpha.ownerId],
      );
      expect((await client.query(`DELETE FROM saved_letters`)).rowCount).toBe(0);
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }

    expect(await visibleTo(alpha.companyId, 'employee')).toBe(0);
    expect(await visibleTo(beta.companyId, 'owner')).toBe(0);
  });

  it('refuses a request with no session', async () => {
    expect(
      (await h.inject({ method: 'GET', url: '/api/owner/letters/offer/saved' })).statusCode,
    ).toBe(401);
  });
});

/**
 * Editing a saved letter (0031).
 *
 * A saved letter stays a copy — nothing rebuilds it — but its owner can correct it. Two
 * things have to hold for that to be safe: the edit changes what the letter SAYS and
 * nothing about whose it is or how it looks, and a letter that has been edited says so.
 */
describe('editing a saved letter', () => {
  async function savedFor(owner: Owner, name: string, email: string, code: string) {
    const { rows } = await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash, employee_code)
       VALUES ($1, 'employee', 'approved', $2, $3, 'x', $4) RETURNING id`,
      [owner.companyId, name, email, code],
    );
    const employeeId = rows[0].id as string;
    const res = await h.inject({
      method: 'POST',
      url: '/api/owner/letters/offer/saved',
      headers: as(owner),
      payload: {
        employeeId,
        design: 4,
        letterhead: LETTERHEAD,
        pages: [
          {
            heading: 'Offer of Employment',
            paragraphs: [`Dear ${name},`, 'You join as a Junior Developer.'],
            fields: [{ label: 'Designation', value: 'Junior Developer' }],
            signer: 'owner',
          },
        ],
        signatoryName: 'Ravi Sharma',
        signatoryTitle: 'Director',
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return { employeeId, id: res.json().letter.id as string };
  }

  const edit = (owner: Owner, id: string, payload: Record<string, unknown>) =>
    h.inject({
      method: 'PUT',
      url: `/api/owner/letters/offer/saved/${id}`,
      headers: as(owner),
      payload,
    });

  const read = async (owner: Owner, id: string) =>
    (
      await h.inject({
        method: 'GET',
        url: `/api/owner/letters/offer/saved/${id}`,
        headers: as(owner),
      })
    ).json().letter;

  const corrected = (overrides: Record<string, unknown> = {}) => ({
    pages: [
      {
        heading: 'Offer of Employment',
        paragraphs: ['Dear Meera Iyer,', 'You join as a Senior Developer.'],
        fields: [
          { label: 'Designation', value: 'Senior Developer' },
          { label: 'Probation', value: 'Three months' },
        ],
        signer: 'both',
      },
    ],
    signatoryName: 'Ravi Sharma',
    signatoryTitle: 'Managing Director',
    ...overrides,
  });

  it('is unedited until somebody edits it', async () => {
    const { id } = await savedFor(alpha, 'Fresh Letter', 'fresh@letters.test', 'EDT1000');
    // NULL, not the save date: "never edited" has to be distinguishable from "edited at
    // the moment it was saved", or the list could not say which letters are untouched.
    expect((await read(alpha, id)).editedAt).toBeNull();
  });

  it('replaces the wording, the fields, the signer and the signatory', async () => {
    const { id } = await savedFor(alpha, 'Meera Iyer', 'meera@letters.test', 'EDT1001');

    const res = await edit(alpha, id, corrected());
    expect(res.statusCode, res.body).toBe(200);

    const letter = await read(alpha, id);
    expect(letter.pages[0].paragraphs).toEqual([
      'Dear Meera Iyer,',
      'You join as a Senior Developer.',
    ]);
    expect(letter.pages[0].fields).toEqual([
      { label: 'Designation', value: 'Senior Developer' },
      { label: 'Probation', value: 'Three months' },
    ]);
    expect(letter.pages[0].signer).toBe('both');
    expect(letter.signatoryTitle).toBe('Managing Director');
    // The response carries the corrected letter too, so the screen need not ask again.
    expect(res.json().letter.pages[0].fields).toHaveLength(2);
  });

  /**
   * AN EDITED LETTER SAYS SO. It keeps the date it was first saved AND gains the date it
   * was changed — a record that can be rewritten must show that it was.
   */
  it('stamps the letter as edited without moving the date it was saved', async () => {
    const { id } = await savedFor(alpha, 'Stamped Letter', 'stamped@letters.test', 'EDT1002');
    const before = await read(alpha, id);

    await edit(alpha, id, corrected());
    const after = await read(alpha, id);

    expect(after.savedAt).toBe(before.savedAt);
    expect(after.editedAt).not.toBeNull();
    expect(new Date(after.editedAt).getTime()).toBeGreaterThanOrEqual(
      new Date(before.savedAt).getTime(),
    );

    // And the list says it too, which is where an owner would look.
    const list = await h.inject({
      method: 'GET',
      url: '/api/owner/letters/offer/saved',
      headers: as(alpha),
    });
    const row = (list.json().letters as { id: string; editedAt: string | null }[]).find(
      (letter) => letter.id === id,
    );
    expect(row?.editedAt).toBe(after.editedAt);
  });

  /**
   * WHOSE IT IS, ITS LETTERHEAD AND ITS DESIGN ARE NOT EDITABLE. A request that sends
   * them is not refused — they are simply not read — and the row is unchanged in all
   * three. A letter for somebody else is another letter.
   */
  it('cannot be pointed at another employee, letterhead or design', async () => {
    const { id, employeeId } = await savedFor(
      alpha,
      'Fixed Owner',
      'fixed@letters.test',
      'EDT1003',
    );
    const other = await savedFor(alpha, 'Other Person', 'otherp@letters.test', 'EDT1004');

    const res = await edit(alpha, id, {
      ...corrected(),
      employeeId: other.employeeId,
      employeeName: 'Other Person',
      design: 9,
      letterhead: { ...LETTERHEAD, companyName: 'Some Other Company' },
    });
    expect(res.statusCode, res.body).toBe(200);

    const letter = await read(alpha, id);
    expect(letter.employeeId).toBe(employeeId);
    expect(letter.employeeName).toBe('Fixed Owner');
    expect(letter.design).toBe(4);
    expect(letter.letterhead).toEqual(LETTERHEAD);
  });

  it('refuses a letter edited down to nothing, and leaves it as it was', async () => {
    const { id } = await savedFor(alpha, 'Kept Letter', 'kept@letters.test', 'EDT1005');
    const before = await read(alpha, id);

    expect((await edit(alpha, id, corrected({ pages: [] }))).statusCode).toBe(400);
    expect(
      (
        await edit(
          alpha,
          id,
          corrected({ pages: [{ heading: 'x', paragraphs: [], fields: [], signer: 'boss' }] }),
        )
      ).statusCode,
    ).toBe(400);

    expect(await read(alpha, id)).toEqual(before);
  });

  it('records who edited it, without copying the wording into the history', async () => {
    const { id } = await savedFor(alpha, 'Logged Edit', 'logged@letters.test', 'EDT1006');
    await edit(alpha, id, corrected());

    const entries = await audit(alpha, 'letter.saved.update');
    expect(entries[0]?.after).toEqual({ kind: 'offer', employee: 'Logged Edit', pages: 1 });
    expect(JSON.stringify(entries[0])).not.toContain('Senior Developer');
  });

  it('is refused to another company, to an unknown letter and to no session', async () => {
    const { id } = await savedFor(alpha, 'Private Letter', 'private@letters.test', 'EDT1007');
    const before = await read(alpha, id);

    // 404, not 403: under RLS the other company's letter does not exist for this owner.
    expect((await edit(beta, id, corrected())).statusCode).toBe(404);
    expect((await edit(alpha, randomUUID(), corrected())).statusCode).toBe(404);
    expect(
      (
        await h.inject({
          method: 'PUT',
          url: `/api/owner/letters/offer/saved/${id}`,
          payload: corrected(),
        })
      ).statusCode,
    ).toBe(401);

    expect(await read(alpha, id)).toEqual(before);
  });
});
