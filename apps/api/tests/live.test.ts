/**
 * The live channel — who is told, and who is not.
 *
 * No database and no sockets: the hub is a map of callbacks and the publisher is one
 * query, so both are tested as what they are. The property that matters most here is the
 * NEGATIVE one. A signal carries no data, but it is still a fact about a company —
 * "something just happened in Requests" — and it must reach nobody in another company
 * and nobody in this one it was not addressed to.
 */

import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import type { LiveSignal } from '@liveattendance/shared';
import {
  MAX_STREAMS_PER_USER,
  createLiveHub,
  createLivePublisher,
  parseLiveEvent,
  spreadFor,
  withLive,
  type LiveViewer,
} from '../src/services/live.service.js';
import { leaveRequestedPush, leaveDecidedPush, type Push } from '../src/services/push.service.js';

const ACME = 'company-acme';
const OTHER = 'company-other';

/** Subscribes a viewer and returns everything it was sent. */
function listen(hub: ReturnType<typeof createLiveHub>, viewer: LiveViewer) {
  const heard: LiveSignal[] = [];
  const evict = vi.fn();
  const leave = hub.subscribe(viewer, (signal) => heard.push(signal), evict);
  return { heard, evict, leave };
}

const owner: LiveViewer = { companyId: ACME, userId: 'owner-1', role: 'owner' };
const priya: LiveViewer = { companyId: ACME, userId: 'priya', role: 'employee' };
const kiran: LiveViewer = { companyId: ACME, userId: 'kiran', role: 'employee' };

describe('who a signal reaches', () => {
  it("'owner' reaches the owner and no employee", () => {
    const hub = createLiveHub();
    const a = listen(hub, owner);
    const b = listen(hub, priya);

    expect(hub.dispatch({ companyId: ACME, to: 'owner', topic: 'requests' })).toBe(1);
    expect(a.heard).toEqual([{ type: 'change', topic: 'requests', spreadMs: 0 }]);
    expect(b.heard).toEqual([]);
  });

  it('named users reach exactly those users, on every stream they hold', () => {
    const hub = createLiveHub();
    const phone = listen(hub, priya);
    const laptop = listen(hub, priya);
    const other = listen(hub, kiran);
    const boss = listen(hub, owner);

    expect(hub.dispatch({ companyId: ACME, to: ['priya'], topic: 'leave' })).toBe(2);
    expect(phone.heard).toHaveLength(1);
    expect(laptop.heard).toHaveLength(1);
    expect(other.heard).toEqual([]);
    // Not even the owner: a decision about Priya's leave is addressed to Priya.
    expect(boss.heard).toEqual([]);
  });

  it("'everyone' reaches the whole company", () => {
    const hub = createLiveHub();
    const all = [listen(hub, owner), listen(hub, priya), listen(hub, kiran)];

    expect(hub.dispatch({ companyId: ACME, to: 'everyone', topic: 'notices' })).toBe(3);
    for (const one of all) expect(one.heard).toHaveLength(1);
  });

  it('NEVER crosses to another company, whatever the audience', () => {
    const hub = createLiveHub();
    const theirs = listen(hub, { companyId: OTHER, userId: 'owner-1', role: 'owner' });
    // The same user id in a different company — an id is not an address on its own.
    const namesake = listen(hub, { companyId: OTHER, userId: 'priya', role: 'employee' });

    hub.dispatch({ companyId: ACME, to: 'everyone', topic: 'notices' });
    hub.dispatch({ companyId: ACME, to: 'owner', topic: 'requests' });
    hub.dispatch({ companyId: ACME, to: ['priya', 'owner-1'], topic: 'leave' });

    expect(theirs.heard).toEqual([]);
    expect(namesake.heard).toEqual([]);
  });

  it('a company with nobody listening costs nothing and tells nobody', () => {
    const hub = createLiveHub();
    expect(hub.dispatch({ companyId: ACME, to: 'everyone', topic: 'notices' })).toBe(0);
  });
});

describe('a delegate hears only about the screens they were granted', () => {
  const delegate = (permissions: string[]): LiveViewer => ({
    companyId: ACME,
    userId: 'delegate-1',
    role: 'viewer',
    permissions,
  });

  it('is told about Requests when granted Requests', () => {
    const hub = createLiveHub();
    const d = listen(hub, delegate(['requests']));

    hub.dispatch({ companyId: ACME, to: 'owner', topic: 'requests' });
    expect(d.heard).toHaveLength(1);
  });

  it('is NOT told about a screen that is not on their list', () => {
    const hub = createLiveHub();
    const d = listen(hub, delegate(['salary', 'rules']));

    hub.dispatch({ companyId: ACME, to: 'owner', topic: 'requests' });
    hub.dispatch({ companyId: ACME, to: 'owner', topic: 'notices' });
    hub.dispatch({ companyId: ACME, to: 'owner', topic: 'attendance' });
    expect(d.heard).toEqual([]);
  });

  it('maps the bell to the Notifications screen, which is named `announcements`', () => {
    const hub = createLiveHub();
    const d = listen(hub, delegate(['announcements']));

    hub.dispatch({ companyId: ACME, to: 'owner', topic: 'notices' });
    expect(d.heard).toHaveLength(1);
  });
});

describe('leaving', () => {
  it('stops delivery, and is safe to call twice', () => {
    const hub = createLiveHub();
    const a = listen(hub, owner);
    expect(hub.size).toBe(1);

    a.leave();
    a.leave();
    expect(hub.size).toBe(0);

    hub.dispatch({ companyId: ACME, to: 'owner', topic: 'requests' });
    expect(a.heard).toEqual([]);
  });

  it('one broken stream does not cost its neighbours their signal', () => {
    const hub = createLiveHub();
    hub.subscribe(
      priya,
      () => {
        throw new Error('socket gone');
      },
      () => {},
    );
    const healthy = listen(hub, kiran);

    expect(() => hub.dispatch({ companyId: ACME, to: 'everyone', topic: 'notices' })).not.toThrow();
    expect(healthy.heard).toHaveLength(1);
  });
});

describe('one account cannot collect streams', () => {
  it('evicts the OLDEST when a user opens one more than the cap', () => {
    const hub = createLiveHub();
    const streams = Array.from({ length: MAX_STREAMS_PER_USER }, () => listen(hub, priya));
    for (const s of streams) expect(s.evict).not.toHaveBeenCalled();

    const newest = listen(hub, priya);
    // The first one opened is the one asked to go — the newest is the tab in front of
    // somebody.
    expect(streams[0]?.evict).toHaveBeenCalledTimes(1);
    expect(streams[1]?.evict).not.toHaveBeenCalled();
    expect(newest.evict).not.toHaveBeenCalled();
  });

  it('counts per user, so a busy company is not one person', () => {
    const hub = createLiveHub();
    const many = Array.from({ length: MAX_STREAMS_PER_USER * 3 }, (_, i) =>
      listen(hub, { companyId: ACME, userId: `user-${i}`, role: 'employee' }),
    );
    for (const s of many) expect(s.evict).not.toHaveBeenCalled();
  });
});

describe('a broadcast is spread out', () => {
  it('asks a few people to react at once', () => {
    expect(spreadFor(0)).toBe(0);
    expect(spreadFor(1)).toBe(0);
    expect(spreadFor(20)).toBe(0);
  });

  it('gives a crowd a window that grows with it, and stops growing', () => {
    expect(spreadFor(100)).toBe(1_000);
    expect(spreadFor(1_000)).toBe(10_000);
    // Nobody waits more than half a minute for a notice, however large the company.
    expect(spreadFor(100_000)).toBe(30_000);
  });

  it('puts the window on the signal it sends', () => {
    const hub = createLiveHub();
    const crowd = Array.from({ length: 50 }, (_, i) =>
      listen(hub, { companyId: ACME, userId: `user-${i}`, role: 'employee' }),
    );

    hub.dispatch({ companyId: ACME, to: 'everyone', topic: 'notices' });
    expect(crowd[0]?.heard).toEqual([{ type: 'change', topic: 'notices', spreadMs: 500 }]);
  });

  it('a resync reaches every stream in every company', () => {
    const hub = createLiveHub();
    const a = listen(hub, owner);
    const b = listen(hub, { companyId: OTHER, userId: 'someone', role: 'employee' });

    hub.resyncAll();
    expect(a.heard).toEqual([{ type: 'resync', spreadMs: 0 }]);
    expect(b.heard).toEqual([{ type: 'resync', spreadMs: 0 }]);
  });
});

describe('a payload from another process is not trusted', () => {
  it('reads the three audiences', () => {
    expect(parseLiveEvent('{"companyId":"c","to":"owner","topic":"requests"}')).toEqual({
      companyId: 'c',
      to: 'owner',
      topic: 'requests',
    });
    expect(parseLiveEvent('{"companyId":"c","to":"everyone","topic":"notices"}')?.to).toBe(
      'everyone',
    );
    expect(parseLiveEvent('{"companyId":"c","to":["a","b"],"topic":"leave"}')?.to).toEqual([
      'a',
      'b',
    ]);
  });

  it.each([
    ['not json', 'nope'],
    ['a bare string', '"owner"'],
    ['no company', '{"to":"owner","topic":"requests"}'],
    ['an empty company', '{"companyId":"","to":"owner","topic":"requests"}'],
    ['a topic nobody defined', '{"companyId":"c","to":"owner","topic":"salary"}'],
    ['an audience nobody defined', '{"companyId":"c","to":"system","topic":"requests"}'],
    ['ids that are not strings', '{"companyId":"c","to":[1,2],"topic":"leave"}'],
  ])('drops %s', (_label, payload) => {
    expect(parseLiveEvent(payload)).toBeNull();
  });
});

describe('publishing', () => {
  /** A pool that records what it was asked to run and never touches a network. */
  function fakePool(result: 'ok' | 'down' = 'ok') {
    const query = vi.fn(async (_sql: string, _params: unknown[]) => {
      if (result === 'down') throw new Error('ECONNREFUSED');
      return { rows: [] };
    });
    return { pool: { query } as unknown as Pool, query };
  }

  const sent = (query: ReturnType<typeof fakePool>['query']) =>
    JSON.parse(String(query.mock.calls[0]?.[1]?.[1])) as { to: unknown; topic: string };

  it('is one pg_notify carrying the event', () => {
    const { pool, query } = fakePool();
    createLivePublisher(pool, () => {}).publish({ companyId: ACME, to: 'owner', topic: 'requests' });

    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[0]).toContain('pg_notify');
    expect(sent(query)).toMatchObject({ companyId: ACME, to: 'owner', topic: 'requests' });
  });

  it('says nothing at all for an empty list of recipients', () => {
    const { pool, query } = fakePool();
    createLivePublisher(pool, () => {}).publish({ companyId: ACME, to: [], topic: 'notices' });
    // And in particular does not widen "nobody" into "everybody".
    expect(query).not.toHaveBeenCalled();
  });

  it('falls back to the whole company when the list would not fit in a NOTIFY', () => {
    const { pool, query } = fakePool();
    const thousand = Array.from({ length: 1_000 }, (_, i) => `00000000-0000-4000-8000-${i}`);
    createLivePublisher(pool, () => {}).publish({ companyId: ACME, to: thousand, topic: 'notices' });

    expect(sent(query).to).toBe('everyone');
    // NOTIFY refuses anything over 8000 bytes; this must be far under it.
    expect(String(query.mock.calls[0]?.[1]?.[1]).length).toBeLessThan(200);
  });

  it('keeps a short list as a list', () => {
    const { pool, query } = fakePool();
    createLivePublisher(pool, () => {}).publish({ companyId: ACME, to: ['a', 'b'], topic: 'leave' });
    expect(sent(query).to).toEqual(['a', 'b']);
  });

  it('never throws and never rejects when the database is away', async () => {
    const { pool } = fakePool('down');
    const log = vi.fn();
    const publisher = createLivePublisher(pool, log);

    expect(() => publisher.publish({ companyId: ACME, to: 'owner', topic: 'requests' })).not.toThrow();
    // The rejection is handled inside; give it a turn to land.
    await new Promise((resolve) => setImmediate(resolve));
    expect(log).toHaveBeenCalledTimes(1);
  });
});

describe('every push also tells the open consoles', () => {
  function fakePush(): Push & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      enabled: false,
      publicKey: '',
      async notify() {
        calls.push('notify');
      },
      async notifyOwner() {
        calls.push('notifyOwner');
      },
    };
  }

  it('notifyOwner publishes to the owner, under the topic the message names', async () => {
    const publish = vi.fn();
    const inner = fakePush();
    const push = withLive(inner, { publish });

    await push.notifyOwner(ACME, leaveRequestedPush('Priya', '2026-10-08', '2026-10-08'));

    expect(publish).toHaveBeenCalledWith({ companyId: ACME, to: 'owner', topic: 'requests' });
    // And the push itself still goes out.
    expect(inner.calls).toEqual(['notifyOwner']);
  });

  it('notify publishes to exactly the users the push is for', async () => {
    const publish = vi.fn();
    const push = withLive(fakePush(), { publish });

    await push.notify(ACME, ['priya'], leaveDecidedPush('approved', '2026-10-08', '2026-10-09'));

    expect(publish).toHaveBeenCalledWith({ companyId: ACME, to: ['priya'], topic: 'leave' });
  });

  it('works when push itself is switched off — the console is then the only channel', () => {
    const publish = vi.fn();
    const push = withLive(fakePush(), { publish });

    expect(push.enabled).toBe(false);
    void push.notifyOwner(ACME, leaveRequestedPush('Priya', '2026-10-08', '2026-10-08'));
    expect(publish).toHaveBeenCalledTimes(1);
  });
});
