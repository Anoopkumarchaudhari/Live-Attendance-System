import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyBaseLogger } from 'fastify';
import { createWebhookAlerter, silentAlerter } from '../src/services/alert.service.js';

/**
 * The thing an alerter has to get right is not sending the alert — it is not sending ten
 * thousand of them.
 *
 * A 500 is rarely alone. A database that has gone away turns every request into one, and
 * a webhook called on each is a self-inflicted flood against the channel that was meant
 * to carry the news: the alert arrives all afternoon and is muted by lunchtime, which is
 * strictly worse than never having sent it.
 */

const log = {
  warn: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
} as unknown as FastifyBaseLogger;

let posts: { url: string; body: unknown }[] = [];

beforeEach(() => {
  posts = [];
  vi.useFakeTimers();
  vi.stubGlobal('fetch', (url: string, init: { body: string }) => {
    posts.push({ url, body: JSON.parse(init.body) });
    return Promise.resolve({ ok: true } as Response);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the webhook alerter', () => {
  it('sends the first one', () => {
    const alerter = createWebhookAlerter('https://hooks.test/x', 'production', log);
    alerter.fire({ title: 'GET /owner/salary failed', detail: 'connection refused' });

    expect(posts).toHaveLength(1);
    expect(posts[0]?.url).toBe('https://hooks.test/x');
    expect((posts[0]?.body as { text: string }).text).toContain('[production]');
    expect((posts[0]?.body as { text: string }).text).toContain('GET /owner/salary failed');
  });

  it('collapses a repeat of the SAME fault', () => {
    const alerter = createWebhookAlerter('https://hooks.test/x', 'production', log);

    // A poller hitting one broken endpoint every ten seconds for two minutes.
    for (let i = 0; i < 12; i++) {
      alerter.fire({ title: 'GET /owner/salary failed', detail: 'connection refused' });
      vi.advanceTimersByTime(10_000);
    }

    expect(posts, 'one problem is one alert, not twelve').toHaveLength(1);
  });

  it('sends it again once the repeat window has passed', () => {
    const alerter = createWebhookAlerter('https://hooks.test/x', 'production', log);
    alerter.fire({ title: 'GET /owner/salary failed', detail: 'x' });
    vi.advanceTimersByTime(5 * 60 * 1000 + 1);
    alerter.fire({ title: 'GET /owner/salary failed', detail: 'x' });

    // Still broken five minutes later is news again — that is the difference between a
    // blip and an outage, and it is the only way the channel shows one.
    expect(posts).toHaveLength(2);
  });

  it('still distinguishes DIFFERENT faults inside that window', () => {
    const alerter = createWebhookAlerter('https://hooks.test/x', 'production', log);
    alerter.fire({ title: 'GET /owner/salary failed', detail: 'x' });
    alerter.fire({ title: 'POST /auth/login/owner failed', detail: 'y' });

    expect(posts, 'two broken things are two alerts').toHaveLength(2);
  });

  it('caps the hour, and says in the log that it did', () => {
    const alerter = createWebhookAlerter('https://hooks.test/x', 'production', log);

    // Thirty distinct faults — a process falling apart rather than one bad route.
    for (let i = 0; i < 30; i++) {
      alerter.fire({ title: `GET /route-${i} failed`, detail: 'boom' });
    }

    expect(posts.length, 'MAX_PER_HOUR').toBe(12);

    // The window rolls, and the swallowed count is reported once rather than lost.
    vi.advanceTimersByTime(60 * 60 * 1000 + 1);
    alerter.fire({ title: 'GET /route-later failed', detail: 'boom' });

    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ suppressed: 18 }),
      expect.stringContaining('rate limit'),
    );
    expect(posts.length, 'a fresh window sends again').toBe(13);
  });

  /**
   * A webhook URL is a bearer credential posting to a third party. What crosses it is
   * what an error RESPONSE already carries; the stack stays in the log on the box.
   */
  it('sends no stack trace, and nothing but the title and the message', () => {
    const alerter = createWebhookAlerter('https://hooks.test/x', 'production', log);
    const err = new Error('relation "users" does not exist');

    alerter.fire({ title: 'GET /owner/employees failed', detail: err.message });

    const text = (posts[0]?.body as { text: string }).text;
    expect(text).not.toContain('at Object');
    expect(text).not.toContain(String(err.stack).split('\n')[1] ?? 'NEVER');
    expect(Object.keys(posts[0]?.body as object)).toEqual(['text']);
  });

  it('never throws when the webhook itself is down', () => {
    vi.stubGlobal('fetch', () => Promise.reject(new Error('ECONNREFUSED')));
    const alerter = createWebhookAlerter('https://hooks.test/x', 'production', log);

    // One failing request must not become two.
    expect(() => alerter.fire({ title: 'x', detail: 'y' })).not.toThrow();
  });

  it('is a no-op with no webhook configured', () => {
    expect(() => silentAlerter.fire({ title: 'x', detail: 'y' })).not.toThrow();
    expect(posts).toHaveLength(0);
  });
});
