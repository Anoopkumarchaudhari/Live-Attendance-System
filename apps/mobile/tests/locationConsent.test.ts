import { expect, it } from 'vitest';
import { phone } from './phone';

it('explains before the phone asks for background location', async () => {
  phone.background = false;
  const { askForBackgroundLocation } = await import('../src/auto/setup');
  const result = await askForBackgroundLocation(async () => {
    expect(phone.asked).toEqual([]);
    return true;
  });
  expect(result).toBe('granted');
  expect(phone.asked).toEqual(['background']);
});

it('asks for nothing after "Not now"', async () => {
  phone.background = false;
  const { askForBackgroundLocation } = await import('../src/auto/setup');
  expect(await askForBackgroundLocation(async () => false)).toBe('denied');
  expect(phone.asked).toEqual([]);
});
