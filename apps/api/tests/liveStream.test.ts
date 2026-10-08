/**
 * The live stream, over a REAL SOCKET.
 *
 * Everything else about the live channel is tested as what it is — the hub as a map of
 * callbacks (live.test.ts), the routes through `inject`. This file exists for the three
 * things neither of those can reach, and each of them is a way the feature would fail in
 * production while every other test stayed green:
 *
 *   the wire      a response that never ends cannot be read through `inject`, which
 *                 waits for the end. Whether the first bytes go out AT ONCE, and with
 *                 the headers that stop a proxy sitting on them, is only visible here.
 *   the round trip  a route publishes, PostgreSQL carries it, this process's listener
 *                 hears it, the hub finds the stream. Four pieces, no test of the join.
 *   the shutdown  closing an HTTP server WAITS for responses in flight, and every one of
 *                 these is in flight by design. If the stream is not ended first, a
 *                 deploy's `systemctl restart` hangs until systemd kills the process.
 */

import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

let h: Harness;
let base = '';
let ownerToken = '';
let companyId = '';

const PASSWORD = 'a-sufficiently-long-password';

/** An open stream, and a way to wait for something to arrive on it. */
async function listen(token?: string) {
  const response = await fetch(`${base}/api/events`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let seen = '';
  let ended = false;

  /** Reads until `wanted` has arrived, the stream ends, or the time runs out. */
  async function until(wanted: string, ms = 8_000): Promise<string> {
    const deadline = Date.now() + ms;
    while (!seen.includes(wanted) && !ended && reader) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      const chunk = await Promise.race([
        reader.read(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), left)),
      ]);
      if (chunk === null) break;
      if (chunk.done) ended = true;
      else seen += decoder.decode(chunk.value, { stream: true });
    }
    return seen;
  }

  return {
    response,
    until,
    /** Waits for the server to close the stream. True if it did, in time. */
    async closed(ms = 8_000): Promise<boolean> {
      await until('\u0000never\u0000', ms);
      return ended;
    },
    cancel: () => reader?.cancel().catch(() => {}),
  };
}

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Live Wire Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@livewire.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@livewire.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: {
      email: 'owner@livewire.test',
      purpose: 'signup',
      code: latestOtpFor(h, 'owner@livewire.test'),
    },
  });
  const complete = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken: details.json().onboardingToken },
  });
  ownerToken = complete.json().accessToken;

  const { rows } = await h.superuser.query(
    `SELECT id FROM companies WHERE name = 'Live Wire Works'`,
  );
  companyId = rows[0].id;

  // A real port, chosen by the OS, on loopback only.
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(h.app.server.address() as AddressInfo).port}`;
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

describe('opening the stream', () => {
  it('refuses a caller with no session', async () => {
    const stream = await listen();
    expect(stream.response.status).toBe(401);
    await stream.cancel();
  });

  it('says it is up AT ONCE, with the headers that stop a proxy sitting on it', async () => {
    const stream = await listen(ownerToken);
    expect(stream.response.status).toBe(200);
    expect(stream.response.headers.get('content-type')).toContain('text/event-stream');
    // `no-transform` is what keeps a compressing proxy from buffering forty-byte events.
    expect(stream.response.headers.get('cache-control')).toContain('no-transform');
    expect(stream.response.headers.get('x-accel-buffering')).toBe('no');

    // Not after the first event, which might be hours away — immediately.
    expect(await stream.until('"ready"', 3_000)).toContain('data: {"type":"ready"}');
    await stream.cancel();
  });
});

describe('a change reaches an open console', () => {
  it('published by another process, straight onto the channel', async () => {
    const stream = await listen(ownerToken);
    await stream.until('"ready"');

    // What the sync worker does: it has no streams of its own, only this.
    await h.superuser.query(`SELECT pg_notify('liveattendance_live', $1)`, [
      JSON.stringify({ companyId, to: 'owner', topic: 'requests' }),
    ]);

    expect(await stream.until('"requests"')).toContain(
      'data: {"type":"change","topic":"requests","spreadMs":0}',
    );
    await stream.cancel();
  });

  it('published by a route, end to end', async () => {
    const stream = await listen(ownerToken);
    await stream.until('"ready"');

    // A holiday buzzes nobody's phone and still changes the strip on every console.
    const saved = await h.inject({
      method: 'PUT',
      url: '/api/owner/holidays/2030-01-26',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { name: 'Republic Day', holidayType: 'national', isPaid: true },
    });
    expect(saved.statusCode, saved.body).toBe(200);

    expect(await stream.until('"notices"')).toContain('"topic":"notices"');
    await stream.cancel();
  });

  it("does NOT carry another company's news", async () => {
    const stream = await listen(ownerToken);
    await stream.until('"ready"');

    // Somebody else's first, then ours. If the first had leaked it would arrive first.
    await h.superuser.query(`SELECT pg_notify('liveattendance_live', $1)`, [
      JSON.stringify({
        companyId: '00000000-0000-4000-8000-000000000000',
        to: 'everyone',
        topic: 'attendance',
      }),
    ]);
    await h.superuser.query(`SELECT pg_notify('liveattendance_live', $1)`, [
      JSON.stringify({ companyId, to: 'everyone', topic: 'leave' }),
    ]);

    const seen = await stream.until('"leave"');
    expect(seen).toContain('"topic":"leave"');
    expect(seen).not.toContain('"attendance"');
    await stream.cancel();
  });
});

describe('shutting down', () => {
  it('ends open streams, so a restart does not wait on them', async () => {
    const stream = await listen(ownerToken);
    await stream.until('"ready"');

    /*
     * `close()` waits for every response in flight. A stream is in flight until it is
     * ended, so without the preClose hook this promise settles only when the reader
     * gives up — and in production the reader is a browser that never does.
     */
    const started = Date.now();
    await h.app.close();
    const took = Date.now() - started;

    expect(took, `close() took ${took}ms`).toBeLessThan(5_000);
    // And the console is told, rather than left holding a dead socket.
    expect(await stream.closed(3_000)).toBe(true);
  });
});
