import { describe, expect, it } from 'vitest';
import { refusal } from './fixtures';
import { phone } from './phone';

const TOKEN = 'AbCdEf0123456789_-xyzQ';
const person = { name: 'New Person', email: ' New@Example.com ', password: 'long enough 1', confirmPassword: 'long enough 1' };
const load = () => import('../src/api/signUp');
const paths = () => phone.requests.map((r) => r.path);

describe('the QR scanner', () => {
  it('reads the token out of a company link and nothing else', async () => {
    const { joinTokenIn } = await load();
    expect(joinTokenIn(`https://vision.example/join/${TOKEN}`)).toBe(TOKEN);
    expect(joinTokenIn(`https://vision.example/join/${TOKEN}/?a=1`)).toBe(TOKEN);
    for (const other of ['https://vision.example/', 'upi://pay?pa=someone@bank', '/join/short', `https://x.example/join/${TOKEN}/../../owner`]) {
      expect(joinTokenIn(other)).toBeNull();
    }
  });
});

describe('joining a company', () => {
  it('by QR sends one request, with no company code', async () => {
    phone.reply = () => ({ body: { companyName: 'Acme' } });
    const { joinByQr } = await load();
    expect((await joinByQr(TOKEN, person)).companyName).toBe('Acme');
    expect(phone.requests).toEqual([
      { path: `/onboarding/join/${TOKEN}`, body: { ...person, email: 'new@example.com' } },
    ]);
  });

  it('by code sends the details, then asks the company', async () => {
    phone.reply = (path) => ({ body: path.endsWith('details') ? { onboardingToken: 't' } : { companyName: 'Acme' } });
    const { joinByCode } = await load();
    await joinByCode(person, { companyEmail: 'owner@example.com', companyCode: 'abcde12345' });
    expect(paths()).toEqual(['/onboarding/employee/details', '/onboarding/employee/join']);
    expect(phone.requests[1]?.body).toEqual({ onboardingToken: 't', companyEmail: 'owner@example.com', companyCode: 'ABCDE12345' });
  });

  it('says what is wrong in plain words, before sending anything', async () => {
    const { joinByQr, joinByCode } = await load();
    const company = { companyEmail: 'owner@example.com', companyCode: 'abcde12345' };
    await expect(joinByQr(TOKEN, { ...person, confirmPassword: 'other' })).rejects.toThrow('do not match');
    await expect(joinByCode({ ...person, name: 'A' }, company)).rejects.toThrow('Enter your full name.');
    await expect(joinByCode(person, { ...company, companyCode: 'abc' })).rejects.toThrow('at least 10 characters');
    expect(phone.requests).toEqual([]);
  });
});

describe('registering a company', () => {
  const form = { ...person, companyName: 'Acme', ownerName: 'Owner', organizationSize: '12', gstin: '' };

  it('keeps the details and emails a code', async () => {
    phone.reply = () => ({ body: { onboardingToken: 't' } });
    const { startCompany } = await load();
    expect(await startCompany(form)).toBe('t');
    expect(paths()).toEqual(['/onboarding/owner/details', '/auth/otp/request']);
    expect(phone.requests[0]?.body).toMatchObject({ organizationSize: 12, email: 'new@example.com' });
    expect(phone.requests[0]?.body).not.toHaveProperty('gstin');
  });

  it('goes on when a code was sent a moment ago, and stops on any other refusal', async () => {
    const { startCompany } = await load();
    const code = (name: string) => (path: string) =>
      path === '/auth/otp/request' ? refusal(name, 429) : { body: { onboardingToken: 't' } };
    phone.reply = code('RESEND_TOO_SOON');
    expect(await startCompany(form)).toBe('t');
    phone.reply = code('RATE_LIMITED');
    await expect(startCompany(form)).rejects.toThrow('RATE_LIMITED');
  });
});
