import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  forgetStoredSession,
  jwtExpiryMs,
  readStoredSession,
  updateStoredToken,
  writeStoredSession,
} from '../lib/storedSession';

/** A JWT-shaped string whose payload carries `exp` — the signature is never checked here. */
function tokenExpiringAt(expSeconds: number): string {
  const body = Buffer.from(JSON.stringify({ sub: 'u1', exp: expSeconds })).toString('base64url');
  return `header.${body}.signature`;
}

function fakeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    raw: map,
  };
}

let store: ReturnType<typeof fakeStorage>;

beforeEach(() => {
  store = fakeStorage();
  vi.stubGlobal('window', { localStorage: store });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('jwtExpiryMs', () => {
  it('reads exp in milliseconds', () => {
    expect(jwtExpiryMs(tokenExpiringAt(1_700_000_000))).toBe(1_700_000_000_000);
  });

  it('is null for anything that is not a readable JWT', () => {
    expect(jwtExpiryMs('nonsense')).toBeNull();
    expect(jwtExpiryMs('a.!!!.c')).toBeNull();
    expect(jwtExpiryMs(`h.${Buffer.from('{"sub":"x"}').toString('base64url')}.s`)).toBeNull();
  });
});

describe('the kept session', () => {
  const me = { user: { id: 'u1', name: 'Priya' } };

  it('round-trips the token and the /auth/me body', () => {
    writeStoredSession('tok', me, 1000);
    expect(readStoredSession(2000)).toEqual({ token: 'tok', me, savedAt: 1000 });
  });

  it('is forgotten on request', () => {
    writeStoredSession('tok', me);
    forgetStoredSession();
    expect(readStoredSession()).toBeNull();
  });

  it('is not used after ninety days, and is cleared when found that old', () => {
    writeStoredSession('tok', me, 0);
    expect(readStoredSession(91 * 24 * 60 * 60 * 1000)).toBeNull();
    expect(store.raw.size).toBe(0);
  });

  it('drops a damaged entry rather than handing it to the shell', () => {
    store.setItem('la.session', '{"token":42}');
    expect(readStoredSession()).toBeNull();
    store.setItem('la.session', 'not json');
    expect(readStoredSession()).toBeNull();
  });

  it('takes a renewed token only for a session already kept', () => {
    updateStoredToken('fresh');
    expect(readStoredSession()).toBeNull();

    writeStoredSession('old', me, 1000);
    updateStoredToken('fresh', 5000);
    expect(readStoredSession(6000)).toEqual({ token: 'fresh', me, savedAt: 5000 });
  });

  it('works without storage at all (server render, private mode)', () => {
    vi.stubGlobal('window', undefined);
    expect(() => writeStoredSession('tok', me)).not.toThrow();
    expect(readStoredSession()).toBeNull();
    expect(() => forgetStoredSession()).not.toThrow();
  });
});
