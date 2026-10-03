/**
 * The company address, in both places it can now come from.
 *
 * THE WIZARD NO LONGER ASKS FOR IT. The six inputs were folded into a disclosure on
 * step 1 — six optional boxes in front of somebody creating an account — and the only
 * screen that ever displayed the result was /owner/profile, which could not edit it.
 * The fields moved there, and `PATCH /owner/company/address` is what they post to.
 *
 * The wizard's half of this file stays, and is now BACKWARD-COMPATIBILITY coverage: the
 * API ships ahead of the web app and a browser holding the previous bundle keeps
 * posting these keys for as long as its cache lives. It still pins the two behaviours
 * that were easy to break silently —
 *
 *   - a blank optional field must land as NULL, not as an empty string
 *   - a blank PIN CODE must not fail validation
 *
 * — and the profile editor below has to honour both of them too, for the harder reason
 * that it is the only way an address is ever corrected.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

let h: Harness;

const PASSWORD = 'a-sufficiently-long-password';

beforeAll(async () => {
  h = await startHarness();
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

/**
 * Drives the wizard with whatever the details step is given, so each test can send
 * exactly the body the browser form would produce.
 */
async function signUpOwner(email: string, details: Record<string, unknown>) {
  const step1 = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Address Test Co',
      ownerName: 'Ravi Sharma',
      email,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      organizationSize: 12,
      ...details,
    },
  });
  expect(step1.statusCode, step1.body).toBe(201);
  const { onboardingToken } = step1.json();

  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email, purpose: 'signup' },
  });
  const verify = await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: { email, purpose: 'signup', code: latestOtpFor(h, email) },
  });
  expect(verify.statusCode, verify.body).toBe(200);

  const complete = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken },
  });
  expect(complete.statusCode, complete.body).toBe(201);
  return { onboardingToken, ...(complete.json() as { companyCode: string; accessToken: string }) };
}

/** Read straight from the table, past RLS — this asserts on storage, not on a view. */
async function companyRow(companyCode: string) {
  const { rows } = await h.superuser.query(
    `SELECT address_line1, address_line2, address_city, address_state,
            address_pincode, address_country
       FROM companies WHERE company_code = $1`,
    [companyCode],
  );
  return rows[0];
}

describe('company address', () => {
  it('stores every field the wizard collects', async () => {
    const { companyCode } = await signUpOwner('addr-full@example.com', {
      addressLine1: '14 Residency Road',
      addressLine2: 'Above the pharmacy',
      addressCity: 'Bengaluru',
      addressState: 'Karnataka',
      addressPincode: '560025',
      addressCountry: 'IN',
    });

    expect(await companyRow(companyCode)).toEqual({
      address_line1: '14 Residency Road',
      address_line2: 'Above the pharmacy',
      address_city: 'Bengaluru',
      address_state: 'Karnataka',
      address_pincode: '560025',
      address_country: 'IN',
    });
  });

  it('stores a blank field as NULL, not as an empty string', async () => {
    // This is what the form sends when the owner fills in nothing: the five free-text
    // fields blank, the pincode omitted. An empty string in the column would claim an
    // address was supplied and is blank, which is a different statement from "none was
    // given" — and would render an empty <address> block on the profile page.
    const { companyCode } = await signUpOwner('addr-blank@example.com', {
      addressLine1: '',
      addressLine2: '',
      addressCity: '',
      addressState: '',
      addressCountry: 'IN',
    });

    const row = await companyRow(companyCode);
    expect(row.address_line1).toBeNull();
    expect(row.address_line2).toBeNull();
    expect(row.address_city).toBeNull();
    expect(row.address_state).toBeNull();
    expect(row.address_pincode).toBeNull();
    // The only one with a default, and it must survive rather than becoming NULL.
    expect(row.address_country).toBe('IN');
  });

  it('rejects a PIN code that is not six digits', async () => {
    const response = await h.inject({
      method: 'POST',
      url: '/api/onboarding/owner/details',
      payload: {
        companyName: 'Bad Pin Co',
        ownerName: 'Ravi Sharma',
        email: 'addr-badpin@example.com',
        password: PASSWORD,
        confirmPassword: PASSWORD,
        organizationSize: 5,
        addressPincode: '56002',
      },
    });
    expect(response.statusCode).toBe(400);
  });

  it('treats an empty PIN code as absent rather than invalid', async () => {
    /**
     * The form OMITS the pincode when blank instead of sending ''. If it ever sends
     * the empty string instead, `/^\d{6}$/` rejects it and the whole signup fails over
     * a field the owner deliberately left alone — so this pins the contract the form
     * is relying on.
     */
    const { companyCode } = await signUpOwner('addr-nopin@example.com', {
      addressLine1: '14 Residency Road',
      addressCity: 'Bengaluru',
    });
    const row = await companyRow(companyCode);
    expect(row.address_pincode).toBeNull();
    expect(row.address_line1).toBe('14 Residency Road');
  });

  it('surfaces the stored address on the owner profile', async () => {
    const { companyCode, accessToken } = await signUpOwner('addr-profile@example.com', {
      addressLine1: '14 Residency Road',
      addressCity: 'Bengaluru',
      addressState: 'Karnataka',
      addressPincode: '560025',
      addressCountry: 'IN',
    });

    const profile = await h.inject({
      method: 'GET',
      url: '/api/owner/profile',
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(profile.statusCode, profile.body).toBe(200);

    const body = profile.json() as {
      company: { address: Record<string, string | null> };
    };
    expect(body.company.address).toMatchObject({
      line1: '14 Residency Road',
      city: 'Bengaluru',
      state: 'Karnataka',
      pincode: '560025',
      country: 'IN',
    });
    expect(await companyRow(companyCode)).toBeTruthy();
  });

  it('keeps an edit made at the review step', async () => {
    // Review PATCHes a partial object that the server spreads over the stored draft,
    // so this is also the guard on the merge not dropping address fields.
    const email = 'addr-review@example.com';
    const step1 = await h.inject({
      method: 'POST',
      url: '/api/onboarding/owner/details',
      payload: {
        companyName: 'Review Co',
        ownerName: 'Ravi Sharma',
        email,
        password: PASSWORD,
        confirmPassword: PASSWORD,
        organizationSize: 5,
        addressCity: 'Bengaluru',
        addressLine1: '14 Residency Road',
      },
    });
    expect(step1.statusCode, step1.body).toBe(201);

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

    const patch = await h.inject({
      method: 'PATCH',
      url: '/api/onboarding/owner/details',
      payload: {
        onboardingToken: step1.json().onboardingToken,
        companyName: 'Review Co',
        ownerName: 'Ravi Sharma',
        email,
        organizationSize: 5,
        addressCity: 'Mysuru',
        // Cleared at review. Sending '' is what makes this possible; omitting it
        // would leave the old value in the draft.
        addressLine1: '',
        addressLine2: '',
        addressState: '',
        addressCountry: 'IN',
      },
    });
    expect(patch.statusCode, patch.body).toBe(200);

    const complete = await h.inject({
      method: 'POST',
      url: '/api/onboarding/owner/complete',
      payload: { onboardingToken: patch.json().onboardingToken },
    });
    expect(complete.statusCode, complete.body).toBe(201);

    const row = await companyRow(complete.json().companyCode);
    expect(row.address_city).toBe('Mysuru');
    expect(row.address_line1).toBeNull();
  });
});

/**
 * PATCH /owner/company/address — the profile page's editor.
 *
 * The wizard no longer asks for an address, so this is the ONLY way a real company
 * gets one, and the only way one is ever corrected. Three behaviours are pinned here
 * because each of them is silently wrong in a way nobody would notice for months:
 *
 *   - a key that was NOT SENT must leave its column alone, or saving the city would
 *     wipe the street
 *   - a key sent BLANK must clear its column to NULL, or an address can be set and
 *     never taken back — the limitation the signup form shipped with
 *   - the change must reach the audit log, because §8.2 promises every change to the
 *     company record is on the history below it
 */
describe('editing the company address from the profile', () => {
  /** Signs up an owner with no address at all, which is what the wizard now produces. */
  async function ownerWithNoAddress(email: string) {
    return signUpOwner(email, {});
  }

  const patch = (accessToken: string, payload: Record<string, unknown>) =>
    h.inject({
      method: 'PATCH',
      url: '/api/owner/company/address',
      headers: { authorization: `Bearer ${accessToken}` },
      payload,
    });

  it('fills in an address the wizard never asked for', async () => {
    const { companyCode, accessToken } = await ownerWithNoAddress('addr-patch-new@example.com');
    expect(await companyRow(companyCode)).toMatchObject({
      address_line1: null,
      address_city: null,
    });

    const res = await patch(accessToken, {
      addressLine1: '14 Residency Road',
      addressCity: 'Bengaluru',
      addressState: 'Karnataka',
      addressPincode: '560025',
    });
    expect(res.statusCode, res.body).toBe(200);

    expect(await companyRow(companyCode)).toMatchObject({
      address_line1: '14 Residency Road',
      address_city: 'Bengaluru',
      address_state: 'Karnataka',
      address_pincode: '560025',
    });
  });

  it('leaves a column alone when its key is absent', async () => {
    const { companyCode, accessToken } = await ownerWithNoAddress('addr-patch-partial@example.com');
    await patch(accessToken, {
      addressLine1: '14 Residency Road',
      addressCity: 'Bengaluru',
    });

    // Only the city is sent this time. The street must survive it.
    const res = await patch(accessToken, { addressCity: 'Mysuru' });
    expect(res.statusCode, res.body).toBe(200);

    expect(await companyRow(companyCode)).toMatchObject({
      address_line1: '14 Residency Road',
      address_city: 'Mysuru',
    });
  });

  it('clears a column when its key is sent blank', async () => {
    const { companyCode, accessToken } = await ownerWithNoAddress('addr-patch-clear@example.com');
    await patch(accessToken, { addressLine2: 'Above the pharmacy', addressPincode: '560025' });
    expect(await companyRow(companyCode)).toMatchObject({
      address_line2: 'Above the pharmacy',
      address_pincode: '560025',
    });

    // An empty string is how a text box says "I deleted this", and a blank PIN code has
    // to pass validation for that to be expressible at all.
    const res = await patch(accessToken, { addressLine2: '', addressPincode: '' });
    expect(res.statusCode, res.body).toBe(200);

    expect(await companyRow(companyCode)).toMatchObject({
      address_line2: null,
      address_pincode: null,
    });
  });

  it('rejects a PIN code that is neither six digits nor empty', async () => {
    const { accessToken } = await ownerWithNoAddress('addr-patch-badpin@example.com');
    const res = await patch(accessToken, { addressPincode: '5600' });
    expect(res.statusCode).toBe(400);
  });

  it('rejects a body with no address fields in it', async () => {
    const { accessToken } = await ownerWithNoAddress('addr-patch-empty@example.com');
    const res = await patch(accessToken, {});
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('NOTHING_TO_UPDATE');
  });

  it('records the change in the audit log, field by field', async () => {
    const { accessToken } = await ownerWithNoAddress('addr-patch-audit@example.com');
    await patch(accessToken, { addressCity: 'Bengaluru' });
    await patch(accessToken, { addressCity: 'Mysuru' });

    const audit = await h.inject({
      method: 'GET',
      url: '/api/owner/audit?action=company.address.update',
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(audit.statusCode, audit.body).toBe(200);

    const entries = audit.json().entries as {
      before: Record<string, unknown> | null;
      after: Record<string, unknown> | null;
    }[];
    expect(entries.length).toBe(2);

    // Newest first, so this is the second edit — and it must carry BOTH halves, or the
    // history drawer has nothing to draw the strike-through from.
    expect(entries[0]?.before).toMatchObject({ address_city: 'Bengaluru' });
    expect(entries[0]?.after).toMatchObject({ address_city: 'Mysuru' });
  });

  it('writes no audit entry when nothing actually changed', async () => {
    const { accessToken } = await ownerWithNoAddress('addr-patch-noop@example.com');
    await patch(accessToken, { addressCity: 'Bengaluru' });
    await patch(accessToken, { addressCity: 'Bengaluru' });

    const audit = await h.inject({
      method: 'GET',
      url: '/api/owner/audit?action=company.address.update',
      headers: { authorization: `Bearer ${accessToken}` },
    });
    // A save button pressed twice is not two facts about the company.
    expect((audit.json().entries as unknown[]).length).toBe(1);
  });

  it('is refused to anybody who is not the owner', async () => {
    const { accessToken } = await ownerWithNoAddress('addr-patch-owner-only@example.com');
    const res = await h.inject({
      method: 'PATCH',
      url: '/api/owner/company/address',
      payload: { addressCity: 'Bengaluru' },
    });
    expect(res.statusCode).toBe(401);
    // The owner's own token still works, so the 401 above is about the caller and not
    // about the route being broken.
    expect((await patch(accessToken, { addressCity: 'Bengaluru' })).statusCode).toBe(200);
  });
});

/**
 * PATCH /owner/company/details — the name, the GSTIN and the size.
 *
 * The three facts on the profile that were typed at signup and then frozen: shown on the
 * Company card, printed on every payslip, and correctable nowhere. Same contract as the
 * address above — partial by key, audited field by field — plus the two things that are
 * particular to these columns:
 *
 *   - the NAME is cached in the company context, so a rename has to reach /auth/me (which
 *     the console header is drawn from) at once, not five minutes later
 *   - the COMPANY CODE must survive a rename untouched, because staff sign in with it
 */
describe('editing the company details from the profile', () => {
  const patch = (accessToken: string, payload: Record<string, unknown>) =>
    h.inject({
      method: 'PATCH',
      url: '/api/owner/company/details',
      headers: { authorization: `Bearer ${accessToken}` },
      payload,
    });

  async function detailsRow(companyCode: string) {
    const { rows } = await h.superuser.query(
      `SELECT name, gstin, organization_size, company_code
         FROM companies WHERE company_code = $1`,
      [companyCode],
    );
    return rows[0];
  }

  it('renames the company, and the header sees the new name at once', async () => {
    const { companyCode, accessToken } = await signUpOwner('details-rename@example.com', {});

    const res = await patch(accessToken, { name: '  Anoop Engineering Pvt Ltd  ' });
    expect(res.statusCode, res.body).toBe(200);

    const row = await detailsRow(companyCode);
    // Trimmed on the way in, like every other name in the product.
    expect(row.name).toBe('Anoop Engineering Pvt Ltd');
    // The code staff sign in with is an identifier, not a label: a rename leaves it alone.
    expect(row.company_code).toBe(companyCode);

    /*
     * /auth/me reads the name from the CACHED company context. Without the invalidation
     * in the route this would still say 'Address Test Co' for the LRU's five minutes —
     * the profile showing one name and the header above it showing another.
     */
    const me = await h.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(me.json().user.companyName).toBe('Anoop Engineering Pvt Ltd');
    expect(me.json().user.companyCode).toBe(companyCode);
  });

  it('sets a GSTIN that arrived after signup, upper-cased, and can take it away again', async () => {
    const { companyCode, accessToken } = await signUpOwner('details-gstin@example.com', {});
    expect((await detailsRow(companyCode)).gstin).toBeNull();

    const set = await patch(accessToken, { gstin: '29abcde1234f1z5' });
    expect(set.statusCode, set.body).toBe(200);
    expect((await detailsRow(companyCode)).gstin).toBe('29ABCDE1234F1Z5');

    // An empty string is how a text box says "cleared", and it must land as NULL: the
    // column's CHECK would refuse '' outright, and the profile's dash means "not set".
    const cleared = await patch(accessToken, { gstin: '' });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect((await detailsRow(companyCode)).gstin).toBeNull();
  });

  it('changes the organisation size, whether it arrives as a number or as text', async () => {
    const { companyCode, accessToken } = await signUpOwner('details-size@example.com', {});

    expect((await patch(accessToken, { organizationSize: 40 })).statusCode).toBe(200);
    expect((await detailsRow(companyCode)).organization_size).toBe(40);

    // A text input sends a string. Refusing "55" would be refusing the form itself.
    expect((await patch(accessToken, { organizationSize: '55' })).statusCode).toBe(200);
    expect((await detailsRow(companyCode)).organization_size).toBe(55);
  });

  it('leaves a column alone when its key is absent', async () => {
    const { companyCode, accessToken } = await signUpOwner('details-partial@example.com', {});
    await patch(accessToken, { gstin: '29ABCDE1234F1Z5', organizationSize: 30 });

    // Only the name is sent. The GSTIN and the size must survive it.
    expect((await patch(accessToken, { name: 'Renamed Co' })).statusCode).toBe(200);
    expect(await detailsRow(companyCode)).toMatchObject({
      name: 'Renamed Co',
      gstin: '29ABCDE1234F1Z5',
      organization_size: 30,
    });
  });

  it('refuses a blank name, a malformed GSTIN and a size of zero, and changes nothing', async () => {
    const { companyCode, accessToken } = await signUpOwner('details-invalid@example.com', {});
    const before = await detailsRow(companyCode);

    // A company with no name is not something a payslip can print. Unlike the GSTIN,
    // the name cannot be cleared.
    expect((await patch(accessToken, { name: '   ' })).statusCode).toBe(400);
    expect((await patch(accessToken, { name: null })).statusCode).toBe(400);
    expect((await patch(accessToken, { gstin: '29ABCDE1234' })).statusCode).toBe(400);
    expect((await patch(accessToken, { organizationSize: 0 })).statusCode).toBe(400);
    expect((await patch(accessToken, { organizationSize: 'many' })).statusCode).toBe(400);

    expect(await detailsRow(companyCode)).toEqual(before);
  });

  it('rejects a body with no details in it', async () => {
    const { accessToken } = await signUpOwner('details-empty@example.com', {});
    const res = await patch(accessToken, {});
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('NOTHING_TO_UPDATE');
  });

  it('records the change field by field, and stays silent when nothing changed', async () => {
    const { accessToken } = await signUpOwner('details-audit@example.com', {});
    await patch(accessToken, { name: 'First Name Co', organizationSize: 12 });
    await patch(accessToken, { name: 'Second Name Co', organizationSize: 12 });
    // A save button pressed twice is not two facts about the company.
    await patch(accessToken, { name: 'Second Name Co' });

    const audit = await h.inject({
      method: 'GET',
      url: '/api/owner/audit?action=company.details.update',
      headers: { authorization: `Bearer ${accessToken}` },
    });
    const entries = audit.json().entries as {
      before: Record<string, unknown> | null;
      after: Record<string, unknown> | null;
    }[];
    expect(entries.length).toBe(2);

    // Newest first. The size was sent again unchanged, so it is NOT in the entry — only
    // the name is, with both halves for the history's strike-through.
    expect(entries[0]?.before).toEqual({ name: 'First Name Co' });
    expect(entries[0]?.after).toEqual({ name: 'Second Name Co' });
  });

  it('is refused to anybody who is not signed in', async () => {
    const res = await h.inject({
      method: 'PATCH',
      url: '/api/owner/company/details',
      payload: { name: 'Hijacked Co' },
    });
    expect(res.statusCode).toBe(401);
  });
});
