/**
 * Reading the live stream.
 *
 * The parser is the part of the live channel that fails only under load: a network hands
 * over bytes wherever it likes, so the cases worth pinning down are the ones where an
 * event does not arrive in one piece.
 */

import { describe, expect, it } from 'vitest';
import {
  MIN_RELOAD_GAP_MS,
  createFrameParser,
  reconnectDelay,
  reloadDelay,
} from '../lib/liveFrames';

const READY = 'data: {"type":"ready"}\n\n';
const REQUESTS = 'data: {"type":"change","topic":"requests","spreadMs":0}\n\n';

describe('the frame parser', () => {
  it('reads an event that arrives whole', () => {
    const parse = createFrameParser();
    expect(parse(READY)).toEqual([{ type: 'ready' }]);
    expect(parse(REQUESTS)).toEqual([{ type: 'change', topic: 'requests', spreadMs: 0 }]);
  });

  it('reads several events from one chunk', () => {
    const parse = createFrameParser();
    expect(parse(READY + REQUESTS + REQUESTS)).toHaveLength(3);
  });

  it('holds half an event until the rest arrives', () => {
    const parse = createFrameParser();
    const cut = 17;

    expect(parse(REQUESTS.slice(0, cut))).toEqual([]);
    expect(parse(REQUESTS.slice(cut))).toEqual([
      { type: 'change', topic: 'requests', spreadMs: 0 },
    ]);
  });

  it('gives the same answer wherever the stream is cut', () => {
    const stream = READY + ': keep-alive\n\n' + REQUESTS + REQUESTS;

    for (let size = 1; size <= stream.length; size++) {
      const parse = createFrameParser();
      const frames = [];
      for (let at = 0; at < stream.length; at += size) {
        frames.push(...parse(stream.slice(at, at + size)));
      }
      expect(frames, `chunks of ${size}`).toHaveLength(3);
    }
  });

  it('treats the heartbeat as nothing', () => {
    const parse = createFrameParser();
    expect(parse(': keep-alive\n\n: keep-alive\n\n')).toEqual([]);
  });

  it('accepts CRLF, which a proxy is entitled to send', () => {
    const parse = createFrameParser();
    expect(parse('data: {"type":"ready"}\r\n\r\n')).toEqual([{ type: 'ready' }]);
  });

  it('drops what is not a signal it understands, and keeps reading', () => {
    const parse = createFrameParser();
    const frames = parse(
      'data: not json\n\n' +
        // A topic from a newer server than this bundle.
        'data: {"type":"change","topic":"payslips","spreadMs":0}\n\n' +
        'data: {"type":"change","topic":"requests"}\n\n' +
        REQUESTS,
    );
    expect(frames).toEqual([{ type: 'change', topic: 'requests', spreadMs: 0 }]);
  });

  it('ignores fields it has no use for', () => {
    const parse = createFrameParser();
    expect(parse('event: change\nid: 7\nretry: 1000\n' + REQUESTS)).toHaveLength(1);
  });
});

describe('reconnecting', () => {
  const lowest = () => 0;
  const highest = () => 0.999999;

  it('never retries in the same instant', () => {
    expect(reconnectDelay(1, lowest)).toBeGreaterThanOrEqual(500);
  });

  it('backs off, and stops at half a minute', () => {
    expect(reconnectDelay(1, highest)).toBeLessThanOrEqual(1_000);
    expect(reconnectDelay(3, highest)).toBeLessThanOrEqual(4_000);
    expect(reconnectDelay(3, lowest)).toBeGreaterThanOrEqual(2_000);
    expect(reconnectDelay(50, highest)).toBeLessThanOrEqual(30_000);
    expect(reconnectDelay(50, lowest)).toBeGreaterThanOrEqual(15_000);
  });

  it('is not the same for everybody', () => {
    expect(reconnectDelay(4, lowest)).not.toBe(reconnectDelay(4, highest));
  });
});

describe('reacting to a signal', () => {
  it('re-reads at once for a signal addressed to one person', () => {
    expect(reloadDelay(0, 60_000, () => 0.5)).toBe(0);
  });

  it('waits a random part of the window a broadcast carries', () => {
    expect(reloadDelay(10_000, 60_000, () => 0.25)).toBe(2_500);
    expect(reloadDelay(10_000, 60_000, () => 0)).toBe(0);
  });

  it('does not re-read twice in the same second', () => {
    expect(reloadDelay(0, 200, () => 0)).toBe(MIN_RELOAD_GAP_MS - 200);
    expect(reloadDelay(0, MIN_RELOAD_GAP_MS, () => 0)).toBe(0);
  });

  it('takes whichever wait is longer', () => {
    expect(reloadDelay(10_000, 200, () => 0.5)).toBe(5_000);
    expect(reloadDelay(100, 200, () => 0.5)).toBe(MIN_RELOAD_GAP_MS - 200);
  });
});
