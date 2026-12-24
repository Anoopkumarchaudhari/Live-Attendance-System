import { describe, expect, it } from 'vitest';
import { refreshed, signIn } from './fixtures';
import { phone } from './phone';

const load = async () => (await import('../src/api/answers')).answers;

describe('answers kept on the phone', () => {
  it('open the screen at the next launch, without the pay', async () => {
    const answers = await load();
    await answers.keep('/me/dashboard', { today: '2026-12-24', totals: { presentDays: 3, payable: '9000.00', monthlySalary: '31000' } }, answers.person());
    expect(Object.values(phone.files).join()).not.toMatch(/9000|31000/);

    const { vi } = await import('vitest');
    vi.resetModules();
    expect(await (await load()).read('/me/dashboard')).toEqual({ today: '2026-12-24', totals: { presentDays: 3 } });
  });

  it('are gone after sign-out, also one that arrives late', async () => {
    const answers = await load();
    const { storage } = await import('../src/session/storage');
    const before = answers.person();
    await answers.keep('/me/leave', { requests: [1] }, before);
    await storage.clearSession();
    await answers.keep('/me/rules', { late: true }, before);
    expect(await answers.read('/me/leave')).toBeUndefined();
    expect(await answers.read('/me/rules')).toBeUndefined();
    expect(phone.files).toEqual({});
  });
});

describe('signing out while the session is being renewed', () => {
  it('does not bring the old session back', async () => {
    signIn();
    phone.reply = () => refreshed;
    const { refreshSession, session } = await import('../src/api/client');
    const { storage } = await import('../src/session/storage');
    const renewing = refreshSession();
    session.change();
    await storage.clearSession();
    await expect(renewing).rejects.toThrow();
    expect(phone.secure['vision.refreshToken']).toBeUndefined();
  });
});
