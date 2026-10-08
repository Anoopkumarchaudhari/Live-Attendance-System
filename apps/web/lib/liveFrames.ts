import { LiveSignal } from '@liveattendance/shared';

/**
 * Reading the live stream — the two pure halves of lib/live.ts.
 *
 * Kept apart from that file for the reason lib/apiErrors.ts is kept apart from lib/api.ts:
 * live.ts imports ./env, which throws when the NEXT_PUBLIC_* keys are absent and so
 * cannot be reached from a plain node test. Everything here is arithmetic and string
 * handling, which is exactly the part worth testing.
 */

/** `ready` is the stream saying it is up. It is not a signal and reaches no screen. */
export type LiveFrame = LiveSignal | { type: 'ready' };

/**
 * Turns the bytes of a `text/event-stream` body into the messages inside it.
 *
 * WHY NOT `EventSource`, which does this for free. It cannot send an Authorization
 * header, and the access token lives in memory precisely so that it is never in a
 * cookie or a URL — the two places EventSource could carry it. So the stream is read
 * with `fetch`, and the framing has to be done here.
 *
 * It is a small format: events are separated by a blank line, a line starting `data:`
 * is payload, and a line starting `:` is a comment — the server's heartbeat. A CHUNK IS
 * NOT AN EVENT, though, and that is the whole reason this holds state: the network hands
 * over bytes wherever it likes, so half a line arriving now and the rest in the next
 * read is ordinary, and a parser that assumed otherwise would drop events only under
 * load, which is the worst time to find out.
 *
 * VALIDATED, not cast. These bytes arrived over a network through at least one proxy,
 * and a frame that is not a signal this build understands is dropped rather than handed
 * to a screen as one — a newer server naming a topic this bundle has never heard of must
 * not throw inside a stream reader with no error boundary.
 */
export function createFrameParser(): (chunk: string) => LiveFrame[] {
  let pending = '';
  let data: string[] = [];

  return (chunk) => {
    const frames: LiveFrame[] = [];
    pending += chunk;

    for (;;) {
      const end = pending.indexOf('\n');
      if (end === -1) break;
      // A proxy is entitled to rewrite line endings, and CRLF is legal in the format.
      const line = pending.slice(0, end).replace(/\r$/, '');
      pending = pending.slice(end + 1);

      if (line === '') {
        // The blank line that ends an event. One with no data was a heartbeat.
        if (data.length > 0) {
          const frame = readFrame(data.join('\n'));
          if (frame) frames.push(frame);
          data = [];
        }
        continue;
      }

      if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      // Comments, and fields this client has no use for (`event:`, `id:`, `retry:`).
    }

    return frames;
  };
}

function readFrame(text: string): LiveFrame | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed === 'object' && parsed !== null && (parsed as { type?: unknown }).type === 'ready') {
    return { type: 'ready' };
  }
  const signal = LiveSignal.safeParse(parsed);
  return signal.success ? signal.data : null;
}

/**
 * How long to wait before reconnecting after `failures` attempts in a row.
 *
 * DOUBLING, CAPPED AT HALF A MINUTE, AND NEVER EXACT. The cap is what a person notices:
 * past it the console is not "live" in any sense they would recognise. The randomness
 * is for everybody else — when the API restarts, every open console loses its stream in
 * the same instant, and a fleet that all retries after exactly one second is a second
 * outage arriving a second after the first one ended.
 *
 * @param random Injected so the arithmetic is testable. `Math.random` in the app.
 */
export function reconnectDelay(failures: number, random: () => number): number {
  const ceiling = Math.min(30_000, 1_000 * 2 ** Math.max(0, failures - 1));
  // Between half the ceiling and all of it: spread out, but never an instant retry.
  return Math.round(ceiling * (0.5 + random() / 2));
}

/**
 * How long a screen waits before re-reading in answer to a signal.
 *
 * Two floors, whichever is later:
 *
 *   `spreadMs`, a random part of it — the server's instruction for a broadcast, so a
 *   notice to five thousand people is not five thousand reads in one second.
 *
 *   A second since this screen last re-read. Twenty people filing leave in the same
 *   minute is twenty signals to one owner; they should see the list fill in, not watch
 *   it reload twenty times.
 */
export const MIN_RELOAD_GAP_MS = 1_000;

export function reloadDelay(
  spreadMs: number,
  sinceLastReloadMs: number,
  random: () => number,
): number {
  const spread = Math.round(random() * Math.max(0, spreadMs));
  const gap = Math.max(0, MIN_RELOAD_GAP_MS - sinceLastReloadMs);
  return Math.max(spread, gap);
}
