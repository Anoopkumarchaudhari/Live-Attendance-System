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
   * The signing row points at an image of the owner's signature. A read-only delegate or
   * a member of staff able to fetch it has what they need to produce a letter the company
   * never wrote, so neither role may see the row at all, and no other company may either.
   */
  it('shows the signing row to the owner and to no other role or company', async () => {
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
        return {
          signing: signing.rows[0].n as number,
          templates: templates.rows[0].n as number,
        };
      } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
      }
    };

    expect(await visibleTo(alpha.companyId, 'owner')).toEqual({ signing: 1, templates: 2 });
    expect(await visibleTo(alpha.companyId, 'viewer')).toEqual({ signing: 0, templates: 0 });
    expect(await visibleTo(alpha.companyId, 'employee')).toEqual({ signing: 0, templates: 0 });
    expect(await visibleTo(beta.companyId, 'owner')).toEqual({ signing: 0, templates: 0 });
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
