import type { FastifyInstance, FastifyRequest } from 'fastify';
import { PushSubscribeRequest, PushUnsubscribeRequest } from '@liveattendance/shared';

import { AppError } from '../plugins/errorHandler.plugin.js';
import type { Push } from '../services/push.service.js';

/**
 * Registering a DEVICE for notifications, and letting go of one.
 *
 * Three routes, and the split between them is about who is speaking:
 *
 *   GET  /push/key                 the server states its public key. No session.
 *   POST /me/push/subscription     this device wants to hear from us.
 *   DELETE /me/push/subscription   it no longer does.
 *
 * WHY THE KEY IS SERVED RATHER THAN BUILT INTO THE WEB BUNDLE. The obvious alternative
 * is NEXT_PUBLIC_VAPID_PUBLIC_KEY, and it has one failure mode that is very hard to
 * diagnose: the two apps read the pair from different halves of the config, so a
 * rotation that updates the API and not the web build leaves the browser subscribing
 * against a key the server no longer signs with. Nothing fails at subscribe time — it
 * fails at SEND time, as a 403 from the push service, weeks later, for every device that
 * subscribed in between. Serving the key from the same process that holds the private
 * half makes the two structurally incapable of disagreeing, and takes the whole feature
 * off the list of things a rebuild is required for.
 *
 * A VAPID PUBLIC KEY IS PUBLIC. It is sent to Google and Apple by every browser that
 * subscribes; it authenticates nothing on its own. Hence no auth on that route.
 */

interface Options {
  push: Push;
}

export async function pushRoutes(fastify: FastifyInstance, opts: Options): Promise<void> {
  const { push } = opts;

  /**
   * `requireAuth`, NOT `requireApproved` — and that is the one deliberate deviation from
   * every other /me/ route in the product.
   *
   * THE MOST VALUABLE NOTIFICATION THIS APP CAN SEND IS "YOU ARE ON THE ROSTER", and it
   * goes to somebody who is, by definition, still pending when they need to register the
   * device that will receive it. Behind `requireApproved` this route refuses exactly the
   * people waiting for the one message they cannot get any other way — they would have
   * to keep opening the app to check, which is the behaviour push exists to replace.
   *
   * The guard being relaxed is a STATUS check, not an identity or tenancy one. The caller
   * still holds a verified token for a real user in an active company; RLS still bounds
   * the row to their company; `self_or_sender` still refuses a row for anybody but them.
   * The widest thing a pending account gains is the ability to be told what happened to
   * its own request.
   */
  const signedIn = { preHandler: fastify.requireAuth };

  function tenantOf(req: FastifyRequest) {
    const tenant = req.tenant;
    if (!tenant) throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
    /*
     * A DELEGATE HAS NO ROW IN `users` (0019), so `push_subscriptions.user_id` has
     * nothing to point at — the insert would fail on the foreign key with a message
     * about a constraint. Refused here instead, in the same words requireApproved uses,
     * so the console shows "this account can only use the owner console" rather than a
     * database error. The read-only transaction would refuse the write regardless; this
     * is the layer that makes the refusal legible.
     */
    if (tenant.role === 'viewer') {
      throw new AppError(
        403,
        'OWNER_CONSOLE_ONLY',
        'This account cannot register a device for notifications.',
      );
    }
    return tenant;
  }

  /**
   * `key: null` is the documented "push is switched off here" answer, and the client
   * treats it as such — it never asks for notification permission, so nobody is shown a
   * browser prompt for a feature this deployment cannot deliver. That is the whole
   * reason this returns a nullable field rather than 404ing: an error would be
   * indistinguishable from the API being down, and the client would retry it forever.
   */
  fastify.get('/push/key', async () => ({
    key: push.enabled ? push.publicKey : null,
  }));

  /**
   * Register this device, or refresh what we hold for it.
   *
   * UPDATE-THEN-INSERT RATHER THAN AN UPSERT, and the reason is RLS rather than taste.
   * `endpoint` is unique across the WHOLE table on purpose (see 0021: the same physical
   * browser must never hold rows under two companies at once), but a row belonging to
   * another company is invisible here — so `ON CONFLICT (endpoint) DO UPDATE` would
   * collide with a row this statement is not permitted to see, and the error it raises
   * says nothing useful about what happened.
   *
   * Spelling it out gives three outcomes that are each answerable:
   *
   *   the row is ours          -> UPDATE refreshes the keys, nothing else changes
   *   there is no row          -> INSERT creates it
   *   the row is somebody's    -> 23505, reported as 409 SUBSCRIPTION_TAKEN
   *
   * THE THIRD CASE IS A SHARED DEVICE — a phone at a reception desk, or one person who
   * is staff at one company and owner of another. The client's answer is to discard the
   * browser subscription and take a fresh one, which mints a NEW endpoint and lands in
   * the second case. The stale row is left alone: it belongs to somebody else, we cannot
   * see it, and the next send to it will get a 404 from the push service and prune it.
   */
  fastify.post('/me/push/subscription', signedIn, async (req, reply) => {
    const tenant = tenantOf(req);
    const body = PushSubscribeRequest.parse(req.body);

    if (!push.enabled) {
      // Refused rather than stored. A subscription nothing will ever be sent to is a row
      // that makes the Notifications toggle say "on" while the phone stays silent.
      throw new AppError(
        503,
        'PUSH_UNAVAILABLE',
        'Notifications are not switched on for this deployment.',
      );
    }

    const userAgent = body.userAgent ?? req.headers['user-agent']?.slice(0, 300) ?? null;

    try {
      const created = await fastify.withTenant(tenant, async (client) => {
        const { rows: updated } = await client.query<{ id: string }>(
          `UPDATE push_subscriptions
              SET p256dh = $2, auth = $3, user_agent = $4, last_used_at = NULL
            WHERE endpoint = $1 AND user_id = $5
        RETURNING id`,
          [body.endpoint, body.keys.p256dh, body.keys.auth, userAgent, tenant.userId],
        );
        if (updated[0]) return false;

        await client.query(
          `INSERT INTO push_subscriptions
             (company_id, user_id, endpoint, p256dh, auth, user_agent)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [tenant.companyId, tenant.userId, body.endpoint, body.keys.p256dh, body.keys.auth, userAgent],
        );
        return true;
      });

      return reply.status(created ? 201 : 200).send({ ok: true });
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw new AppError(
          409,
          'SUBSCRIPTION_TAKEN',
          'This device is already registered to another account. Turn notifications off ' +
            'and on again to re-register it.',
        );
      }
      throw err;
    }
  });

  /**
   * Stop notifying this device.
   *
   * NOT SCOPED TO A COMPANY BY HAND — `self_or_sender` refuses a row belonging to anybody
   * but the caller, so this can only ever remove one of their own. A DELETE that matches
   * nothing returns ok: the caller's goal is "this device is not registered", and it is
   * not. Reporting 404 would make the client's own sign-out path noisy for the ordinary
   * case where the row was already pruned as dead.
   */
  fastify.delete('/me/push/subscription', signedIn, async (req) => {
    const tenant = tenantOf(req);
    const body = PushUnsubscribeRequest.parse(req.body);

    const removed = await fastify.withTenant(tenant, async (client) => {
      const { rowCount } = await client.query(
        `DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2`,
        [body.endpoint, tenant.userId],
      );
      return rowCount ?? 0;
    });

    return { ok: true, removed };
  });
}
