/**
 * The company address, from the signup wizard through to the companies row.
 *
 * The six address columns and the Zod schema for them existed from 0001_init, but the
 * owner wizard never collected them — so every company created by a real signup had
 * NULLs and the profile page's address block never rendered. These tests cover the
 * path now that it is wired up, and they pin the two behaviours that are easy to break
 * silently:
 *
 *   - a blank optional field must land as NULL, not as an empty string
 *   - a blank PIN CODE must not fail validation, because the wizard omits it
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
