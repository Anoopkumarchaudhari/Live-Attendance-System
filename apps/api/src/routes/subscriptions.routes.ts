import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import {
  SubscriptionRenewRequest,
  SubscriptionUpsertRequest,
  Uuid,
  type Subscription,
} from '@liveattendance/shared';

import { AppError } from '../plugins/errorHandler.plugin.js';
import { byUser } from '../plugins/rateLimit.plugin.js';
import type { Env } from '../env.js';
import { localDateFor } from '../services/company.service.js';
import { diff, writeAudit } from '../services/audit.service.js';
import { delegateActorName } from '../services/delegateAccess.service.js';
import { decryptField, encryptField } from '../services/crypto.service.js';
import { clearStaleSubscriptionAlerts } from '../services/subscriptionAlerts.service.js';
import {
  deleteSubscription,
  fetchRenewals,
  fetchSubscription,
  fetchSubscriptions,
  fetchSubscriptionSecret,
  insertSubscription,
  renewSubscription,
  updateSubscription,
  type PasswordChange,
} from '../db/queries/subscriptions.queries.js';

interface Options {
  /** For FIELD_ENCRYPTION_KEY — the saved passwords are encrypted under it. */
  env: Env;
}

/**
 * Subscriptions (0036) — the services the company pays for, the login for each, and when
 * each runs out.
 *
 * Behind `requireOwner`, like the rest of /owner. A delegate reaches these only if the
 * owner granted them Subscriptions: "View" opens the list and its renewal history, and
 * only "View & change" edits, renews or REVEALS a saved password (a POST, so it needs
 * change access — see delegateAccess.service.ts). Writes stay owner-only at the policy
 * (0038); a delegate's admitted change runs with the owner's authority, under their own
 * name in the change history.
 *
 * A FILE OF ITS OWN rather than more of owner.routes.ts: nothing here touches attendance,
 * and the one thing it needs that the owner routes do not — the encryption key — stays
 * out of a file that has no other use for it.
 */
export async function subscriptionRoutes(
  fastify: FastifyInstance,
  opts: Options,
): Promise<void> {
  const { env } = opts;
  const owner = { preHandler: fastify.requireOwner };

  function context(req: FastifyRequest) {
    const tenant = req.tenant;
    const company = req.company;
    if (!tenant || !company)
      throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
    return { tenant, company, today: localDateFor(company.timezone) };
  }

  /**
   * Actor identity for the audit trail, read in the transaction that writes the entry.
   * A delegate's change is recorded under the delegate's name — see `actor` in
   * owner.routes.ts for why the owner's would be the wrong one.
   */
  async function actorIn(client: PoolClient, req: FastifyRequest) {
    const { tenant } = context(req);
    let actorName: string;
    if (tenant.delegate) {
      actorName = delegateActorName(tenant.delegate.name);
    } else {
      const { rows } = await client.query<{ name: string }>(
        `SELECT name FROM users WHERE id = $1`,
        [tenant.userId],
      );
      actorName = rows[0]?.name ?? '';
    }
    return {
      actorId: tenant.userId,
      actorName,
      actorRole: 'owner' as const,
      ip: req.ip,
      userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
    };
  }

  /**
   * What the change history may say about a subscription.
   *
   * NOT the username, the password or the notes. The log is permanent, it is shown on the
   * profile screen, and notes are exactly where people write a PIN or a recovery code. An
   * edit to any of those three is recorded as having happened, never as what it said.
   */
  const auditable = (s: Subscription) => ({
    name: s.name,
    provider: s.provider,
    loginUrl: s.loginUrl,
    price: s.price,
    currency: s.currency,
    billingCycle: s.billingCycle,
    billingInterval: s.billingInterval,
    purchaseDate: s.purchaseDate,
    expiryDate: s.expiryDate,
    autoRenew: s.autoRenew,
  });

  const subscriptionId = (req: FastifyRequest) =>
    Uuid.parse((req.params as { id: string }).id);

  const notFound = () =>
    new AppError(
      404,
      'NOT_FOUND',
      'That subscription was not found. It may have been deleted.',
    );

  /** Reads back a row this transaction has just written — it cannot be missing. */
  async function reread(client: PoolClient, id: string, today: string): Promise<Subscription> {
    const subscription = await fetchSubscription(client, id, today);
    if (!subscription)
      throw new Error(`Subscription ${id} vanished inside its own transaction.`);
    return subscription;
  }

  /** The list, the soonest to run out first, with the company's today to count from. */
  fastify.get('/owner/subscriptions', owner, async (req) => {
    const { tenant, today } = context(req);
    const subscriptions = await fastify.withTenant(tenant, (client) =>
      fetchSubscriptions(client, today),
    );
    return { today, subscriptions };
  });

  fastify.post('/owner/subscriptions', owner, async (req, reply) => {
    const { tenant, today } = context(req);
    const body = SubscriptionUpsertRequest.parse(req.body);
    const encryptedPassword = body.password
      ? encryptField(body.password, env.FIELD_ENCRYPTION_KEY)
      : null;

    const subscription = await fastify.withTenant(tenant, async (client) => {
      const id = await insertSubscription(client, {
        companyId: tenant.companyId,
        userId: tenant.userId,
        body,
        encryptedPassword,
      });
      const created = await reread(client, id, today);

      await writeAudit(client, tenant.companyId, {
        ...(await actorIn(client, req)),
        action: 'subscription.create',
        entity: 'subscriptions',
        entityId: id,
        after: { ...auditable(created), hasPassword: created.hasPassword },
      });

      return created;
    });

    return reply.status(201).send({ subscription });
  });

  /**
   * Edits one. Everything is replaced except the password, which follows the
   * keep / remove / replace rule on SubscriptionUpsertRequest.
   */
  fastify.put('/owner/subscriptions/:id', owner, async (req) => {
    const { tenant, today } = context(req);
    const id = subscriptionId(req);
    const body = SubscriptionUpsertRequest.parse(req.body);

    const password: PasswordChange =
      body.password === undefined
        ? { kind: 'keep' }
        : body.password === null
          ? { kind: 'clear' }
          : { kind: 'set', encrypted: encryptField(body.password, env.FIELD_ENCRYPTION_KEY) };

    const subscription = await fastify.withTenant(tenant, async (client) => {
      const before = await fetchSubscription(client, id, today);
      if (!before) throw notFound();

      await updateSubscription(client, { id, userId: tenant.userId, body, password });
      // A date that has moved takes its "about to expire" alert off the bell with it.
      await clearStaleSubscriptionAlerts(client);
      const after = await reread(client, id, today);

      const changed = diff(auditable(before), auditable(after));
      await writeAudit(client, tenant.companyId, {
        ...(await actorIn(client, req)),
        action: 'subscription.update',
        entity: 'subscriptions',
        entityId: id,
        before: { name: before.name, ...changed.before },
        after: {
          name: after.name,
          ...changed.after,
          // That these changed, and never to what — see `auditable`.
          ...(before.username !== after.username ? { username: 'changed' } : {}),
          ...(before.notes !== after.notes ? { notes: 'changed' } : {}),
          ...(password.kind === 'set' ? { password: 'replaced' } : {}),
          ...(password.kind === 'clear' && before.hasPassword ? { password: 'removed' } : {}),
        },
      });

      return after;
    });

    return { subscription };
  });

  /**
   * Removes one, and its renewal history with it.
   *
   * A REAL DELETE: these are the company's own notes about its own accounts, not a ledger
   * anybody else relies on. The change history keeps that it happened, and what it was.
   */
  fastify.delete('/owner/subscriptions/:id', owner, async (req) => {
    const { tenant } = context(req);
    const id = subscriptionId(req);

    await fastify.withTenant(tenant, async (client) => {
      const removed = await deleteSubscription(client, id);
      if (!removed) throw notFound();
      await clearStaleSubscriptionAlerts(client);

      await writeAudit(client, tenant.companyId, {
        ...(await actorIn(client, req)),
        action: 'subscription.delete',
        entity: 'subscriptions',
        entityId: removed.id,
        before: { name: removed.name },
      });
    });

    return { ok: true };
  });

  /**
   * The saved password, decrypted, for one subscription.
   *
   * A POST, NOT A GET. Reading it is an event worth a line in the change history, and a
   * GET is something a browser, a proxy or a link preview may make on its own. It is also
   * never cached (`no-store`), and rate-limited per account: an owner copying a few
   * passwords is nowhere near the limit, and a script walking the whole list is.
   */
  fastify.post(
    '/owner/subscriptions/:id/password',
    { ...owner, config: { rateLimit: byUser(30, 60_000) } },
    async (req, reply) => {
      const { tenant } = context(req);
      const id = subscriptionId(req);

      const password = await fastify.withTenant(tenant, async (client) => {
        const secret = await fetchSubscriptionSecret(client, id);
        if (!secret) throw notFound();
        if (!secret.encryptedPassword) return null;

        let plaintext: string;
        try {
          plaintext = decryptField(secret.encryptedPassword, env.FIELD_ENCRYPTION_KEY);
        } catch {
          /*
           * GCM refuses a ciphertext made under another key rather than returning garbage
           * — which is what a changed FIELD_ENCRYPTION_KEY does to every saved password.
           * Said plainly, with the way out: typing it in again replaces it.
           */
          throw new AppError(
            409,
            'PASSWORD_UNREADABLE',
            'The saved password for this subscription can no longer be read. Edit the ' +
              'subscription and enter the password again to replace it.',
          );
        }

        await writeAudit(client, tenant.companyId, {
          ...(await actorIn(client, req)),
          action: 'subscription.password.view',
          entity: 'subscriptions',
          entityId: id,
          after: { name: secret.name },
        });

        return plaintext;
      });

      reply.header('cache-control', 'no-store');
      return { password };
    },
  );

  /** One subscription's renewals, newest first. */
  fastify.get('/owner/subscriptions/:id/renewals', owner, async (req) => {
    const { tenant, today } = context(req);
    const id = subscriptionId(req);

    return fastify.withTenant(tenant, async (client) => {
      // Asked first so an unknown id is a 404 and not an empty history that looks real.
      if (!(await fetchSubscription(client, id, today))) throw notFound();
      return { renewals: await fetchRenewals(client, id) };
    });
  });

  /**
   * Records a renewal: the history gains a row, and the subscription's expiry (and, when
   * one is given, its price) moves to what was just paid for.
   */
  fastify.post('/owner/subscriptions/:id/renew', owner, async (req) => {
    const { tenant, today } = context(req);
    const id = subscriptionId(req);
    const body = SubscriptionRenewRequest.parse(req.body);

    const subscription = await fastify.withTenant(tenant, async (client) => {
      const result = await renewSubscription(client, {
        companyId: tenant.companyId,
        userId: tenant.userId,
        id,
        body,
      });

      if (!result.ok) {
        if (result.reason === 'not_found') throw notFound();
        if (result.reason === 'not_forward') {
          throw new AppError(
            409,
            'RENEWAL_NOT_FORWARD',
            `It is already paid up until ${result.currentExpiry}. The new expiry date has ` +
              `to be after that — if it was recorded twice, nothing more needs doing.`,
            { currentExpiry: result.currentExpiry },
          );
        }
        throw new AppError(
          400,
          'RENEWAL_BEFORE_PURCHASE',
          `The new expiry date cannot be before it was bought, on ${result.purchaseDate}.`,
        );
      }
      await clearStaleSubscriptionAlerts(client);

      await writeAudit(client, tenant.companyId, {
        ...(await actorIn(client, req)),
        action: 'subscription.renew',
        entity: 'subscriptions',
        entityId: id,
        before: { name: result.name, expiryDate: result.previousExpiry },
        after: {
          name: result.name,
          expiryDate: body.newExpiry,
          renewedOn: body.renewedOn,
          price: body.price,
          currency: result.currency,
        },
      });

      return reread(client, id, today);
    });

    return { subscription };
  });
}
