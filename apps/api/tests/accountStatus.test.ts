import { describe, expect, it, vi } from 'vitest';
import {
  ACCOUNT_STATUS_FRESH_MS,
  companyCheckedRecently,
  createAccountStatusCache,
  invalidateAccount,
  isTrustedApproval,
  userKey,
} from '../src/services/accountStatus.service.js';
import type { CacheBus } from '../src/services/cacheBus.js';

/**
 * The thirty-second window that saves two queries on every authenticated request. What
 * must hold: only 'approved' is ever trusted, nothing is trusted past the window, and a
 * switch-off made through the app reaches every instance at once.
 */
describe('isTrustedApproval', () => {
  const now = 1_000_000;

  it('trusts a fresh approval', () => {
    expect(isTrustedApproval({ status: 'approved', role: 'employee', at: now - 1_000 }, now)).toBe(
      true,
    );
  });

  it('stops trusting it once the window has passed', () => {
    expect(
      isTrustedApproval(
        { status: 'approved', role: 'employee', at: now - ACCOUNT_STATUS_FRESH_MS },
        now,
      ),
    ).toBe(false);
  });

  it('never trusts anything but approved, so approval and refusal land at once', () => {
    for (const status of ['pending', 'inactive', 'rejected', 'deleted']) {
      expect(isTrustedApproval({ status, role: 'employee', at: now }, now), status).toBe(false);
    }
    expect(isTrustedApproval(undefined, now)).toBe(false);
  });
});

describe('companyCheckedRecently', () => {
  it('holds for the window and not after', () => {
    const cache = createAccountStatusCache();
    expect(companyCheckedRecently(cache, 'c1', 5_000)).toBe(false);
    cache.companyCheckedAt.set('c1', 5_000);
    expect(companyCheckedRecently(cache, 'c1', 5_000 + ACCOUNT_STATUS_FRESH_MS - 1)).toBe(true);
    expect(companyCheckedRecently(cache, 'c1', 5_000 + ACCOUNT_STATUS_FRESH_MS)).toBe(false);
    expect(companyCheckedRecently(cache, 'c2', 5_000)).toBe(false);
  });
});

describe('invalidateAccount', () => {
  it('forgets the person here, then tells the other instances', () => {
    const cache = createAccountStatusCache();
    cache.users.set(userKey('c1', 'u1'), { status: 'approved', role: 'employee', at: Date.now() });
    cache.users.set(userKey('c1', 'u2'), { status: 'approved', role: 'employee', at: Date.now() });

    const publish = vi.fn(() => {
      // Evicted before the announcement, so this instance is never the stale one.
      expect(cache.users.has(userKey('c1', 'u1'))).toBe(false);
    });
    const bus: CacheBus = { publish, close: async () => {} };

    invalidateAccount(cache, 'c1', 'u1', bus);
    expect(publish).toHaveBeenCalledWith({ kind: 'user', companyId: 'c1', userId: 'u1' });
    expect(cache.users.has(userKey('c1', 'u2'))).toBe(true);
  });

  it('does not throw when the announcement fails — the write already stands', () => {
    const cache = createAccountStatusCache();
    const bus: CacheBus = {
      publish: () => {
        throw new Error('redis down');
      },
      close: async () => {},
    };
    expect(() => invalidateAccount(cache, 'c1', 'u1', bus)).not.toThrow();
  });
});
