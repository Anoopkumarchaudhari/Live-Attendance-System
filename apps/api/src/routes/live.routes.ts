import { PassThrough } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { ACCESS_TOKEN_TTL_SECONDS, type LiveSignal } from '@liveattendance/shared';

import { AppError } from '../plugins/errorHandler.plugin.js';
import type { LiveHub } from '../services/live.service.js';

/**
 * GET /events — the stream an open console listens on. See live.service.ts for what
 * travels down it and why that is never data.
 *
 * SERVER-SENT EVENTS, NOT A POLL AND NOT A WEBSOCKET.
 *
 *   A faster poll is the obvious fix and the wrong one at this product's size. Every
 *   authenticated request re-reads the company row (auth.plugin.ts, `skipCache`), so ten
 *   thousand open consoles asking "anything new?" every ten seconds is a thousand
 *   database reads a second to learn, almost every time, that nothing happened. A stream
 *   pays for authentication once, when it opens, and then costs a socket.
 *
 *   A WebSocket would carry it too, and needs an upgrade path through every proxy in
 *   front of the API for a channel that only ever speaks one way. This is an ordinary
 *   GET with a long body: it goes through Next's rewrite and Caddy unchanged.
 *
 * `requireAuth`, NOT `requireApproved`, for the reason push.routes.ts gives: the one
 * person who most needs to hear "you are on the roster" the moment it happens is still
 * pending when they start listening.
 */

interface Options {
  hub: LiveHub;
}

/**
 * A comment line every 25 seconds, on every open stream.
 *
 * Not for the browser — for whatever sits between it and this process. A proxy that
 * sees a connection carry nothing for a minute is entitled to conclude it is dead and
 * close it, and a stream that only speaks when something happens is silent for hours.
 */
const HEARTBEAT_MS = 25_000;

/**
 * A stream whose reader has stopped reading is closed rather than buffered for.
 *
 * Signals are forty bytes, so this much unsent data is not a slow phone — it is a
 * connection nobody is on the other end of, and holding its backlog for it is how a
 * process leaks memory one abandoned tab at a time. A real console reconnects.
 */
const MAX_BACKLOG_BYTES = 64 * 1024;

const frame = (message: LiveSignal | { type: 'ready' }) => `data: ${JSON.stringify(message)}\n\n`;

export async function liveRoutes(fastify: FastifyInstance, opts: Options): Promise<void> {
  const { hub } = opts;

  /** Every open stream's `close`, so the heartbeat and a shutdown can reach them all. */
  const open = new Map<PassThrough, () => void>();

  const heartbeat = setInterval(() => {
    for (const stream of open.keys()) stream.write(': keep-alive\n\n');
  }, HEARTBEAT_MS);
  // Decoration on connections that already exist; it must never be what keeps the
  // process alive after everything else has stopped.
  heartbeat.unref();

  /**
   * `preClose`, not `onClose`. Closing the server WAITS for connections that are in the
   * middle of a response, and every one of these is in the middle of a response by
   * design — so without this a restart hangs until the last console happens to leave.
   * On Windows that is the old process still holding the port when `tsx watch` starts
   * the new one.
   */
  fastify.addHook('preClose', async () => {
    clearInterval(heartbeat);
    for (const close of [...open.values()]) close();
  });

  fastify.get('/events', { preHandler: fastify.requireAuth }, async (req, reply) => {
    const tenant = req.tenant;
    if (!tenant) throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');

    const stream = new PassThrough();
    let unsubscribe: () => void = () => {};

    const close = () => {
      if (!open.delete(stream)) return;
      clearTimeout(lifetime);
      unsubscribe();
      if (!stream.writableEnded) stream.end();
    };

    /**
     * NO STREAM OUTLIVES THE TOKEN THAT OPENED IT.
     *
     * The token is checked once, here, and a stream is otherwise a session with no
     * expiry: sign somebody out, turn a delegate off, remove an employee, and they
     * would go on hearing that things were happening for as long as the tab stayed
     * open. Ending it at the access token's own lifetime gives revocation the same
     * fifteen-minute bound every other request already has. The console reconnects with
     * a fresh token, which is the moment a revoked session finds out.
     */
    const lifetime = setTimeout(close, ACCESS_TOKEN_TTL_SECONDS * 1000);
    lifetime.unref();

    open.set(stream, close);
    unsubscribe = hub.subscribe(
      {
        companyId: tenant.companyId,
        userId: tenant.userId,
        role: tenant.role,
        ...(tenant.permissions ? { permissions: tenant.permissions } : {}),
      },
      (signal) => {
        if (stream.writableLength > MAX_BACKLOG_BYTES) {
          close();
          return;
        }
        stream.write(frame(signal));
      },
      close,
    );

    // Fastify destroys the stream when the browser goes away; the response closing is
    // the same fact seen from the other side. Either one releases the subscription.
    stream.on('close', close);
    reply.raw.on('close', close);

    // The first bytes, written before the headers are flushed with them: the console
    // treats this as "the stream is up", and it is what makes a buffering proxy let go
    // of the response it would otherwise sit on until the first real event.
    stream.write(frame({ type: 'ready' }));

    return reply
      .header('Content-Type', 'text/event-stream; charset=utf-8')
      /*
       * `no-transform` is the load-bearing half. Compression in front of this — Next's
       * own, in the rewrite that proxies /api — buffers a body until it has enough to
       * compress, and forty-byte events never are: the stream connects and then says
       * nothing. A response marked no-transform is passed through untouched.
       */
      .header('Cache-Control', 'no-cache, no-transform')
      // The same instruction, in the dialect nginx listens to.
      .header('X-Accel-Buffering', 'no')
      .send(stream);
  });
}
