import { expect, it } from 'vitest';
import { fixAt } from './fixtures';
import { phone } from './phone';

it('answers in words when the phone cannot give a location', async () => {
  phone.currentFix = async () => {
    throw new Error('Location provider is unavailable');
  };
  const { positionForPunch } = await import('../src/punch/location');
  const result = await positionForPunch();
  expect(result).toMatchObject({ ok: false, reason: 'failed' });
  expect(!result.ok && result.message).toMatch(/location/i);
});

it('still gives a good position', async () => {
  phone.currentFix = async () => fixAt(0);
  const { positionForPunch } = await import('../src/punch/location');
  expect((await positionForPunch()).ok).toBe(true);
});
