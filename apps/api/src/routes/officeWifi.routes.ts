import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  Bssid,
  OfficeAccessPointCreate,
  OfficeNetworkCreate,
  OfficeWifiSettings,
  Uuid,
  WIFI_TRUST_AFTER_PEOPLE,
  type OfficeWifiResponse,
} from '@liveattendance/shared';
import { AppError } from '../plugins/errorHandler.plugin.js';
import { writeAudit } from '../services/audit.service.js';
import type { CacheBus } from '../services/cacheBus.js';
import {
  addAccessPoint,
  addOfficeNetwork,
  deleteOfficeNetwork,
  fetchOfficeNetworks,
  removeAccessPoint,
} from '../services/officeWifi.service.js';
import { invalidateRules, type RulesCache } from '../services/rules.service.js';

interface Options {
  rulesCache: RulesCache;
  cacheBus: CacheBus;
}

/**
 * The owner's office Wi-Fi (migration 0046): the two rules, the Wi-Fi names, and the
 * access points under each, owner-added or learned.
 *
 * ITS OWN FILE, not more of owner.routes.ts: the card on the Rules page loads and saves
 * it on its own, and nothing here is part of the rules PATCH's one-transaction save.
 *
 * OWNER ONLY. A Designate Owner is refused: these routes are not in the delegate route
 * map (delegateAccess.service.ts), and an unlisted route is refused. Adding them under
 * 'rules' there is the change that would open them up.
 *
 * Every change drops the cached rules, so the next punch is judged by it.
 */
export async function officeWifiRoutes(fastify: FastifyInstance, opts: Options): Promise<void> {
  const { rulesCache, cacheBus } = opts;
  const owner = { preHandler: fastify.requireOwner };

  function context(req: FastifyRequest) {
    const tenant = req.tenant;
    if (!tenant) throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
    return tenant;
  }

  async function ownerName(req: FastifyRequest): Promise<string> {
    const tenant = context(req);
    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{ name: string }>(`SELECT name FROM users WHERE id = $1`, [
        tenant.userId,
      ]);
      return rows[0]?.name ?? '';
    });
  }

  function idParam(raw: unknown): string {
    const parsed = Uuid.safeParse(raw);
    if (!parsed.success) throw new AppError(404, 'NOT_FOUND', 'That Wi-Fi is not on the list.');
    return parsed.data;
  }

  fastify.get('/owner/office-wifi', owner, async (req): Promise<OfficeWifiResponse> => {
    const tenant = context(req);
    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{
        wifi_punch: boolean;
        checkout_location: boolean;
        has_area: boolean;
      }>(
        `SELECT wifi_punch, checkout_location,
                (geofence_lat IS NOT NULL AND geofence_lng IS NOT NULL) AS has_area
           FROM attendance_rules`,
      );
      const rules = rows[0];
      if (!rules) throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');
      return {
        wifiPunch: rules.wifi_punch,
        checkoutLocation: rules.checkout_location,
        hasArea: rules.has_area,
        trustAfterPeople: WIFI_TRUST_AFTER_PEOPLE,
        networks: await fetchOfficeNetworks(client),
      };
    });
  });

  fastify.put('/owner/office-wifi/settings', owner, async (req) => {
    const tenant = context(req);
    const body = OfficeWifiSettings.parse(req.body);
    const name = await ownerName(req);

    await fastify.withTenant(tenant, async (client) => {
      const { rows: before } = await client.query<{ wifi_punch: boolean; checkout_location: boolean }>(
        `SELECT wifi_punch, checkout_location FROM attendance_rules FOR UPDATE`,
      );
      const { rows: after } = await client.query<{ wifi_punch: boolean; checkout_location: boolean }>(
        `UPDATE attendance_rules
            SET wifi_punch = COALESCE($1, wifi_punch),
                checkout_location = COALESCE($2, checkout_location),
                updated_at = now()
          RETURNING wifi_punch, checkout_location`,
        [body.wifiPunch ?? null, body.checkoutLocation ?? null],
      );
      await writeAudit(client, tenant.companyId, {
        actorId: tenant.userId,
        actorName: name,
        actorRole: 'owner',
        action: 'rules.office_wifi.settings',
        entity: 'attendance_rules',
        entityId: tenant.companyId,
        before: before[0] ?? null,
        after: after[0] ?? null,
        ip: req.ip,
        userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
      });
    });

    invalidateRules(rulesCache, tenant.companyId, cacheBus);
    return { ok: true };
  });

  fastify.post('/owner/office-wifi/networks', owner, async (req, reply) => {
    const tenant = context(req);
    const body = OfficeNetworkCreate.parse(req.body);
    const name = await ownerName(req);

    const result = await fastify.withTenant(tenant, async (client) => {
      const added = await addOfficeNetwork(client, {
        companyId: tenant.companyId,
        ssid: body.ssid,
        label: body.label ?? null,
        createdBy: tenant.userId,
      });
      if (added.ok) {
        await writeAudit(client, tenant.companyId, {
          actorId: tenant.userId,
          actorName: name,
          actorRole: 'owner',
          action: 'rules.office_wifi.add',
          entity: 'office_networks',
          entityId: added.id,
          before: null,
          after: { ssid: body.ssid, label: body.label ?? null },
          ip: req.ip,
          userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
        });
      }
      return added;
    });

    if (!result.ok) {
      throw result.code === 'DUPLICATE'
        ? new AppError(409, 'WIFI_ALREADY_ADDED', `"${body.ssid}" is already on the list.`)
        : new AppError(409, 'TOO_MANY_WIFI', 'That is the most Wi-Fi names a company can have. Remove one first.');
    }
    invalidateRules(rulesCache, tenant.companyId, cacheBus);
    return reply.status(201).send({ id: result.id });
  });

  fastify.delete('/owner/office-wifi/networks/:id', owner, async (req) => {
    const tenant = context(req);
    const id = idParam((req.params as { id?: string }).id);
    const name = await ownerName(req);

    const removed = await fastify.withTenant(tenant, async (client) => {
      const gone = await deleteOfficeNetwork(client, id);
      if (gone) {
        await writeAudit(client, tenant.companyId, {
          actorId: tenant.userId,
          actorName: name,
          actorRole: 'owner',
          action: 'rules.office_wifi.remove',
          entity: 'office_networks',
          entityId: id,
          before: { ssid: gone.ssid },
          after: null,
          ip: req.ip,
          userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
        });
      }
      return gone;
    });

    if (!removed) throw new AppError(404, 'NOT_FOUND', 'That Wi-Fi is not on the list.');
    invalidateRules(rulesCache, tenant.companyId, cacheBus);
    return { ok: true };
  });

  fastify.post('/owner/office-wifi/networks/:id/access-points', owner, async (req, reply) => {
    const tenant = context(req);
    const id = idParam((req.params as { id?: string }).id);
    const body = OfficeAccessPointCreate.parse(req.body);
    const name = await ownerName(req);

    const added = await fastify.withTenant(tenant, async (client) => {
      const ok = await addAccessPoint(client, {
        companyId: tenant.companyId,
        networkId: id,
        bssid: body.bssid,
        addedBy: tenant.userId,
      });
      if (ok) {
        await writeAudit(client, tenant.companyId, {
          actorId: tenant.userId,
          actorName: name,
          actorRole: 'owner',
          action: 'rules.office_wifi.add_access_point',
          entity: 'office_networks',
          entityId: id,
          before: null,
          after: { bssid: body.bssid },
          ip: req.ip,
          userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
        });
      }
      return ok;
    });

    if (!added) throw new AppError(404, 'NOT_FOUND', 'That Wi-Fi is not on the list.');
    invalidateRules(rulesCache, tenant.companyId, cacheBus);
    return reply.status(201).send({ ok: true });
  });

  fastify.delete('/owner/office-wifi/networks/:id/access-points/:bssid', owner, async (req) => {
    const tenant = context(req);
    const params = req.params as { id?: string; bssid?: string };
    const id = idParam(params.id);
    const bssid = Bssid.safeParse(params.bssid ?? '');
    if (!bssid.success) throw new AppError(404, 'NOT_FOUND', 'That access point is not on the list.');
    const name = await ownerName(req);

    const removed = await fastify.withTenant(tenant, async (client) => {
      const gone = await removeAccessPoint(client, id, bssid.data);
      if (gone) {
        await writeAudit(client, tenant.companyId, {
          actorId: tenant.userId,
          actorName: name,
          actorRole: 'owner',
          action: 'rules.office_wifi.remove_access_point',
          entity: 'office_networks',
          entityId: id,
          before: { bssid: bssid.data },
          after: null,
          ip: req.ip,
          userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
        });
      }
      return gone;
    });

    if (!removed) throw new AppError(404, 'NOT_FOUND', 'That access point is not on the list.');
    invalidateRules(rulesCache, tenant.companyId, cacheBus);
    return { ok: true };
  });
}
