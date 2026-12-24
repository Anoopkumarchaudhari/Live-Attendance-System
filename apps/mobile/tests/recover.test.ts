import { describe, expect, it, vi } from 'vitest';
import { liveLoaded } from '../src/punch/today';
import { phone } from './phone';

const tell = (state: object) => phone.network.forEach((listener) => listener(state));

describe('an error goes by itself', () => {
  it('asks again the moment the network returns, and stops when told', async () => {
    vi.useFakeTimers();
    const { keepTrying } = await import('../src/api/recover');
    const attempt = vi.fn(async () => undefined);
    const stop = keepTrying(attempt);
    tell({ isConnected: true, isInternetReachable: true });
    expect(attempt).toHaveBeenCalledTimes(0); // it was there all along
    tell({ isConnected: false, isInternetReachable: false });
    tell({ isConnected: true, isInternetReachable: null });
    expect(attempt).toHaveBeenCalledTimes(1);
    stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(phone.network.size).toBe(0);
  });

  it('keeps asking a server that is down, further and further apart, only in front', async () => {
    vi.useFakeTimers();
    const { keepTrying } = await import('../src/api/recover');
    const attempt = vi.fn(async () => {
      throw new Error('down');
    });
    const stop = keepTrying(attempt);
    await vi.advanceTimersByTimeAsync(4_600);
    expect(attempt).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(attempt.mock.calls.length).toBeGreaterThan(12);
    expect(attempt.mock.calls.length).toBeLessThan(25);
    const before = attempt.mock.calls.length;
    phone.front = 'background';
    await vi.advanceTimersByTimeAsync(120_000);
    expect(attempt).toHaveBeenCalledTimes(before);
    stop();
  });
});

describe('Live opens when everything has answered', () => {
  const yes = { data: {}, error: null };
  const no = { data: null, error: null };
  const failed = { data: null, error: new Error('no signal') };
  it('waits for the day, the rules and the place', () => {
    const place = { needed: true, fix: null, problem: null };
    expect(liveLoaded(no, yes, { ...place, needed: false })).toBe(false);
    expect(liveLoaded(yes, no, { ...place, needed: false })).toBe(false);
    expect(liveLoaded(yes, yes, place)).toBe(false);
    expect(liveLoaded(yes, yes, { ...place, fix: {} })).toBe(true);
    expect(liveLoaded(yes, yes, { ...place, needed: false })).toBe(true);
  });
  it('does not wait on what failed', () => {
    expect(liveLoaded(failed, failed, { needed: false, fix: null, problem: null })).toBe(true);
    expect(liveLoaded(yes, yes, { needed: true, fix: null, problem: 'denied' })).toBe(true);
  });
});
