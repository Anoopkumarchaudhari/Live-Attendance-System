import {
  EmployeeDetailsRequest,
  EmployeeJoinRequest,
  OwnerDetailsRequest,
  QrJoinRequest,
} from '@liveattendance/shared';
import { publicApi } from './client';
import { ApiError } from './errors';

/**
 * Signing up: the website's own routes (onboarding.routes.ts), with nobody signed in.
 * Each form is checked by the shared schema first, so a mistake is said without a request.
 */

type Schema<T> = {
  safeParse(value: unknown): { success: true; data: T } | { success: false; error: { issues: { message: string; path: PropertyKey[] }[] } };
};

/** Where the shared schema has only Zod's own words ("Too small: expected string…"). */
const WORDS: Record<string, string> = {
  name: 'Enter your full name.',
  ownerName: 'Enter your full name.',
  companyName: 'Enter the company name.',
  organizationSize: 'Enter the number of staff.',
  email: 'Enter a valid email address.',
  companyEmail: 'Enter the owner’s email address.',
};

function checked<T>(schema: Schema<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw new ApiError(400, 'CHECK_FORM', WORDS[String(issue?.path[0])] ?? issue?.message ?? 'Check what you typed.');
}

export interface Person {
  name: string;
  email: string;
  password: string;
  confirmPassword: string;
}

/**
 * The join token in what the camera read: the company's QR holds `https://…/join/<token>`.
 * Null for any other QR. The token is only ever sent to Vision's own server, whatever
 * address the code carried, and the server says which company it is.
 */
export function joinTokenIn(text: string): string | null {
  return /\/join\/([A-Za-z0-9_-]{20,64})\/?(?:[?#].*)?$/.exec(text.trim())?.[1] ?? null;
}

export function companyOfQr(token: string): Promise<{ companyName: string }> {
  return publicApi(`/onboarding/join/${token}`);
}

export async function joinByQr(token: string, person: Person): Promise<{ companyName: string }> {
  return publicApi(`/onboarding/join/${token}`, { method: 'POST', body: checked(QrJoinRequest, person) });
}

export async function joinByCode(
  person: Person,
  company: { companyEmail: string; companyCode: string },
): Promise<{ companyName: string }> {
  const details = checked(EmployeeDetailsRequest, person);
  // Before the first request too, so a mistyped code doesn't cost one.
  checked(EmployeeJoinRequest, { onboardingToken: '', ...company });
  const { onboardingToken } = await publicApi<{ onboardingToken: string }>('/onboarding/employee/details', {
    method: 'POST',
    body: details,
  });
  return publicApi('/onboarding/employee/join', {
    method: 'POST',
    body: checked(EmployeeJoinRequest, { onboardingToken, ...company }),
  });
}

export interface NewCompany extends Omit<Person, 'name'> {
  companyName: string;
  ownerName: string;
  organizationSize: string;
  gstin: string;
}

/** Keeps the details on the server and emails a code. Returns the token for the last step. */
export async function startCompany(form: NewCompany): Promise<string> {
  const { gstin, organizationSize, ...rest } = form;
  const details = checked(OwnerDetailsRequest, {
    ...rest,
    ...(gstin.trim() ? { gstin } : {}),
    ...(organizationSize.trim() ? { organizationSize } : {}),
  });
  const { onboardingToken } = await publicApi<{ onboardingToken: string }>('/onboarding/owner/details', {
    method: 'POST',
    body: details,
  });
  try {
    await sendSignUpCode(form.email);
  } catch (err) {
    // Went back and forward within a minute: the code already sent still works.
    if (!(err instanceof ApiError && err.code === 'RESEND_TOO_SOON')) throw err;
  }
  return onboardingToken;
}

export function sendSignUpCode(email: string): Promise<unknown> {
  return publicApi('/auth/otp/request', { method: 'POST', body: { email: email.trim(), purpose: 'signup' } });
}

export function verifySignUpCode(email: string, code: string): Promise<unknown> {
  return publicApi('/auth/otp/verify', { method: 'POST', body: { email: email.trim(), purpose: 'signup', code } });
}

export function finishCompany(onboardingToken: string): Promise<{ companyCode: string; companyName: string }> {
  return publicApi('/onboarding/owner/complete', { method: 'POST', body: { onboardingToken } });
}
