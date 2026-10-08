import type { PoolClient } from 'pg';
import { deviceLabel } from './device.service.js';
import {
  sharedDeviceLoginPush,
  sharedDevicePunchPush,
  type PushMessage,
} from './push.service.js';

/**
 * Noticing one phone being used for several accounts — see migration 0032.
 *
 * TWO MOMENTS, one module, because they are the same observation made at different
 * points in the same sequence:
 *
 *   SIGN-IN   somebody signs in on a phone another account was using minutes ago.
 *             Nothing has been recorded yet; this is the earliest the pattern is visible.
 *   PUNCH     a phone records attendance for a second account on the same working day.
 *             This is the fact itself, and the only one that flags a punch.
 *
 * ONE CARD ABOUT ONE PHONE, NOT TWO. In the usual sequence the second moment follows the
 * first by seconds — sign in, tap — and an owner was shown two alerts naming the same two
 * people on the same phone, which reads as the same message twice. The sign-in is the
 * EARLY WARNING for the punch; once the punch alert names everybody the sign-in alert
 * does, the warning has been overtaken by the fact and is withdrawn (`supersedeLoginAlert`),
 * and a later sign-in by people already on the punch alert is not raised again. A
 * sign-in alert survives only while it knows something the punch alert does not: an
 * account that used the phone and has not recorded anything from it.
 *
 * BOTH FLAG AND NEITHER REFUSES. Two people who genuinely share a handset produce
 * exactly these rows, and the staff using this app are the ones least able to recover
 * from being turned away at the gate — so the sign-in succeeds, the punch records, and
 * the owner is the one who gets to say what it meant.
 *
 * EVERY FUNCTION HERE RUNS INSIDE THE CALLER'S TRANSACTION, under a 'system' context
 * with app.company_id already set, and opens none of its own. The punch half is called
 * from `applyPunchRecord`, which the drain batches fifty to a transaction; a function
 * that committed on its own would break that batch in two.
 *
 * WHAT COMES BACK is the push to send, or null. It is RETURNED rather than sent because
 * a push must go out after the work it describes has committed (push.service.ts), and
 * only the caller knows when that is.
 */

/** Where both alerts land: the owner's Notifications screen. */
export const NOTIFICATIONS_URL = '/owner/announcements';

/**
 * How recently another account must have been active on a phone for a sign-in to count
 * as "straight after".
 *
 * Half an hour. The fraud is a matter of seconds — sign out, sign in, tap — so this is
 * generous for it, and it is short enough that a handset passed from the morning shift
 * to the afternoon one is not reported as anything.
 */
export const DEVICE_SWITCH_WINDOW_MINUTES = 30;

export interface AlertPerson {
  userId: string;
  name: string;
  employeeCode: string | null;
  /** Punch alerts: what this person recorded from the phone that day. */
  punches?: { type: 'in' | 'out'; at: string }[];
  /** Sign-in alerts: when this account was last active on the phone. */
  seenAt?: string;
}

/** The structured half of a stored notification — what the screen draws its rows from. */
export interface AlertData {
  /** The company's local date the alert is about. */
  workDate: string;
  /** A short tag for the phone, so two of them in one company can be told apart. */
  device: string;
  people: AlertPerson[];
}

/**
 * "Anoop Kumar and Priya Menon", "A, B and C", "A, B, C, D and 3 more".
 *
 * Capped, because this sentence is a notification body and a shared kiosk on a busy
 * morning could otherwise produce one forty names long. The full list is in `data`.
 */
function nameList(names: string[]): string {
  const MAX = 4;
  const shown = names.slice(0, MAX);
  const hidden = names.length - shown.length;
  if (hidden > 0) return `${shown.join(', ')} and ${hidden} more`;
  if (shown.length <= 1) return shown[0] ?? '';
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/** One alert per kind, per phone, per day — the two keys the functions below agree on. */
const punchAlertKey = (day: string, deviceHash: string) => `shared-punch:${day}:${deviceHash}`;
const loginAlertKey = (day: string, deviceHash: string) => `shared-login:${day}:${deviceHash}`;

/**
 * Who a stored alert names.
 *
 * Read defensively: `data` is jsonb coming back out of a table, and a row written by an
 * older build — or by hand — must make this return fewer people, not throw inside a
 * punch.
 */
function namedIn(data: Partial<AlertData> | null | undefined): Set<string> {
  const ids = new Set<string>();
  for (const person of data?.people ?? []) {
    if (person && typeof person.userId === 'string') ids.add(person.userId);
  }
  return ids;
}

/**
 * Withdraws the sign-in alert for a phone once the punch alert says everything it did.
 *
 * DELETED, NOT MARKED READ. Read alerts stay on the owner's screen, dimmed, as the
 * record that they were told — and this one would stay there as a second card about the
 * same phone and the same people. Nothing is lost with it: every account it named is on
 * the punch alert, beside the times they punched.
 *
 * ONLY WHEN FULLY COVERED. Three accounts signed in and two of them punched is a
 * sign-in alert that still knows something — the third — and it is left alone until
 * that person punches too.
 *
 * The day in the key is the punch's working day, and a sign-in is filed under the
 * calendar day it happened on. For a night shift those differ, the keys do not meet,
 * and both alerts stand. That is the safe direction to be wrong in.
 */
async function supersedeLoginAlert(
  client: PoolClient,
  alert: { workDate: string; deviceHash: string; punched: ReadonlySet<string> },
): Promise<void> {
  const { rows } = await client.query<{ id: string; data: Partial<AlertData> | null }>(
    `SELECT id, data FROM notifications
      WHERE dedupe_key = $1 AND kind = 'shared_device_login'`,
    [loginAlertKey(alert.workDate, alert.deviceHash)],
  );

  for (const row of rows) {
    const named = namedIn(row.data);
    if (named.size === 0) continue;
    if ([...named].every((userId) => alert.punched.has(userId))) {
      await client.query(`DELETE FROM notifications WHERE id = $1`, [row.id]);
    }
  }
}

/**
 * Writes the owner's notification, or rewrites the one already there for this phone
 * and day.
 *
 * `INSERT ... SELECT FROM users WHERE role = 'owner'` rather than a looked-up id: there
 * is exactly one owner per company (0001's partial unique index), and resolving it in
 * the statement means the punch path spends no extra round trip finding out who that is.
 *
 * @param renotify True when somebody NEW has joined the alert. Only then is the row put
 *   back to unread and moved to the top; a later punch by a person already named updates
 *   the detail quietly. Otherwise an owner who had read "2 people" would have it bounce
 *   back unread every time one of those two checked out.
 *
 * @returns Whether the row was CREATED by this call rather than rewritten. A new row is
 *   news whatever `renotify` says — see the note on concurrency in
 *   `flagSharedDevicePunch` for the case that makes the distinction matter.
 */
async function storeOwnerNotification(
  client: PoolClient,
  notification: {
    kind: 'shared_device_punch' | 'shared_device_login';
    dedupeKey: string;
    title: string;
    body: string;
    data: AlertData;
    renotify: boolean;
  },
): Promise<boolean> {
  // `xmax = 0` is true only for a row this statement inserted; an ON CONFLICT update
  // stamps xmax with the updating transaction. It is how one statement can say which
  // of its two branches ran.
  const { rows } = await client.query<{ created: boolean }>(
    `INSERT INTO notifications (company_id, user_id, kind, dedupe_key, title, body, url, data)
     SELECT current_setting('app.company_id')::uuid, o.id, $1, $2, $3, $4, $5, $6::jsonb
       FROM users o
      WHERE o.role = 'owner'
     ON CONFLICT (company_id, user_id, dedupe_key) DO UPDATE
       SET title = EXCLUDED.title,
           body = EXCLUDED.body,
           data = EXCLUDED.data,
           read_at = CASE WHEN $7::boolean THEN NULL ELSE notifications.read_at END,
           updated_at = CASE WHEN $7::boolean THEN now() ELSE notifications.updated_at END
     RETURNING (xmax = 0) AS created`,
    [
      notification.kind,
      notification.dedupeKey,
      notification.title,
      notification.body,
      NOTIFICATIONS_URL,
      JSON.stringify(notification.data),
      notification.renotify,
    ],
  );
  // No row at all means the company has no owner to tell — nothing was stored, so
  // there is nothing to push about either.
  return rows[0]?.created ?? false;
}

/**
 * A punch has just been written. Did its phone already record somebody else today?
 *
 * ONE INDEXED LOOKUP per punch that carries a device, on `punches_by_device`, and it
 * runs in the drain rather than on the request — so the 09:00 spike pays for it after
 * the response has gone, and an outage does not stop anybody checking in (invariant 3).
 * It is a read of the punch log, not a counter: nothing here is a running total that
 * could drift (invariant 11).
 *
 * THE WHOLE DAY IS RE-READ, NOT JUST THIS PUNCH, for the reason derivation does the
 * same: punches drain out of order. If B's check-in lands before A's, B's pass finds
 * nobody and A's finds both — and because every pass flags every punch it can see, the
 * result is the same rows whichever order they arrived in.
 *
 * TWO PUNCHES COMMITTING AT THE SAME INSTANT CAN MISS EACH OTHER. Each transaction reads
 * before the other has committed, so each sees only its own account and neither flags.
 * It is not locked against, on purpose: an advisory lock per phone would close it and
 * would also let the API's flush and the drain deadlock over a punch they are both
 * applying. The window is milliseconds wide, the fraud this exists for needs a sign-out
 * and a sign-in between its two punches, and the miss does not last — the next punch
 * from that phone (the check-out, at the latest) re-reads the day and flags all of it.
 * That late pass is why a CREATED notification is pushed even when nobody "joined".
 *
 * @returns The push for the owner when this punch ADDED A PERSON to the phone's day, and
 *   null otherwise — including for the first account on the phone, which is everybody
 *   on an ordinary morning.
 */
export async function flagSharedDevicePunch(
  client: PoolClient,
  punch: { userId: string; deviceHash: string; workDate: string },
): Promise<PushMessage | null> {
  /*
   * `work_date` is the day the punch was FILED under, which is what "the same day"
   * should mean for a night shift. The punched_at bounds are only there to keep the
   * index scan to a few rows on a phone with a year of history behind it: a day either
   * side covers every timezone and the small-hours check-out that attaches to yesterday.
   */
  const { rows } = await client.query<{
    user_id: string;
    punch_type: 'in' | 'out';
    punched_at: Date;
    name: string;
    employee_code: string | null;
  }>(
    `SELECT p.user_id, p.punch_type, p.punched_at, u.name, u.employee_code
       FROM punches p
       JOIN attendance a ON a.id = p.attendance_id
       JOIN users u ON u.id = p.user_id
      WHERE p.device_hash = $1
        AND a.work_date = $2::date
        AND p.punched_at >= ($2::date - 1)
        AND p.punched_at <  ($2::date + 3)
      ORDER BY p.punched_at ASC`,
    [punch.deviceHash, punch.workDate],
  );

  // In the order each person first used the phone, which is the order worth reading.
  const people = new Map<string, AlertPerson>();
  for (const row of rows) {
    const person = people.get(row.user_id) ?? {
      userId: row.user_id,
      name: row.name,
      employeeCode: row.employee_code,
      punches: [],
    };
    person.punches?.push({ type: row.punch_type, at: new Date(row.punched_at).toISOString() });
    people.set(row.user_id, person);
  }

  if (people.size < 2) return null;

  /*
   * EVERY punch from this phone today, not only the one that tipped it over. The first
   * account's check-in was unremarkable when it was written and is half of the question
   * now; flagging only the later one would point at one of two people for something
   * that takes both. ON CONFLICT makes re-running this for each later punch free.
   */
  await client.query(
    `INSERT INTO suspicious_punches
       (company_id, punch_id, user_id, work_date, punch_type, punched_at, device_hash)
     SELECT current_setting('app.company_id')::uuid, p.id, p.user_id, a.work_date,
            p.punch_type, p.punched_at, p.device_hash
       FROM punches p
       JOIN attendance a ON a.id = p.attendance_id
      WHERE p.device_hash = $1
        AND a.work_date = $2::date
        AND p.punched_at >= ($2::date - 1)
        AND p.punched_at <  ($2::date + 3)
     ON CONFLICT (punch_id) DO NOTHING`,
    [punch.deviceHash, punch.workDate],
  );

  // This punch is already in the set, so exactly one row of theirs means it was their
  // first from this phone today — the moment a new person joined.
  const joined = rows.filter((row) => row.user_id === punch.userId).length <= 1;
  const list = [...people.values()];

  const created = await storeOwnerNotification(client, {
    kind: 'shared_device_punch',
    dedupeKey: punchAlertKey(punch.workDate, punch.deviceHash),
    // The same sentence the push carries, so the lock screen and the list agree.
    title: sharedDevicePunchPush(list.length).title,
    body: `${nameList(list.map((p) => p.name))} recorded attendance from the same phone.`,
    data: { workDate: punch.workDate, device: deviceLabel(punch.deviceHash), people: list },
    renotify: joined,
  });

  await supersedeLoginAlert(client, {
    workDate: punch.workDate,
    deviceHash: punch.deviceHash,
    punched: new Set(people.keys()),
  });

  return joined || created ? sharedDevicePunchPush(list.length) : null;
}

/**
 * Somebody has just signed in. Was another account using this phone moments ago?
 *
 * "USING" MEANS ANY OF THREE THINGS, whichever is latest: the session was opened, it was
 * last refreshed, or it was signed out. The third matters most — the pattern this is
 * for is sign out, then sign in as somebody else, and a session that has just been
 * revoked is the freshest evidence there is that the phone was in another account.
 *
 * EMPLOYEE ACCOUNTS ONLY, on both sides. An owner who opens their console on the office
 * handset is not what this is looking for, and the route that calls it is the staff
 * sign-in, which refuses owners anyway.
 *
 * @param login.today The company's LOCAL date — it names the notification's day, and a
 *   UTC date would split one morning across two rows for a company east of Greenwich.
 */
export async function flagSharedDeviceLogin(
  client: PoolClient,
  login: { userId: string; deviceHash: string; today: string },
): Promise<PushMessage | null> {
  const { rows: others } = await client.query<{
    user_id: string;
    name: string;
    employee_code: string | null;
    seen_at: Date;
  }>(
    // GREATEST ignores NULLs, so a session never refreshed and never revoked is judged
    // by when it was opened.
    `SELECT DISTINCT ON (s.user_id)
            s.user_id, u.name, u.employee_code,
            GREATEST(s.issued_at, s.last_seen_at, s.revoked_at) AS seen_at
       FROM refresh_sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.device_hash = $1
        AND s.user_id <> $2
        AND u.role = 'employee'
        AND GREATEST(s.issued_at, s.last_seen_at, s.revoked_at)
              > now() - make_interval(mins => $3::int)
      ORDER BY s.user_id, seen_at DESC`,
    [login.deviceHash, login.userId, DEVICE_SWITCH_WINDOW_MINUTES],
  );

  if (others.length === 0) return null;

  const { rows: self } = await client.query<{ name: string; employee_code: string | null }>(
    `SELECT name, employee_code FROM users WHERE id = $1`,
    [login.userId],
  );
  if (!self[0]) return null;

  const dedupeKey = loginAlertKey(login.today, login.deviceHash);

  /*
   * Whoever was already named on today's alert for this phone, so a fourth account
   * extends the list instead of replacing it — and so two people handing a phone back
   * and forth all morning produce one notification rather than one per sign-in.
   */
  const { rows: existing } = await client.query<{ data: Partial<AlertData> | null }>(
    `SELECT data FROM notifications WHERE dedupe_key = $1 LIMIT 1`,
    [dedupeKey],
  );
  const known = new Map<string, AlertPerson>();
  for (const person of existing[0]?.data?.people ?? []) {
    if (person && typeof person.userId === 'string') known.set(person.userId, person);
  }

  const incoming: AlertPerson[] = [
    ...others.map((row) => ({
      userId: row.user_id,
      name: row.name,
      employeeCode: row.employee_code,
      seenAt: new Date(row.seen_at).toISOString(),
    })),
    {
      userId: login.userId,
      name: self[0].name,
      employeeCode: self[0].employee_code,
      seenAt: new Date().toISOString(),
    },
  ];

  /*
   * ALREADY SAID, AND SAID WITH MORE. If today's punch alert for this phone names every
   * account involved here, the owner has been told these people share it — with the
   * times they recorded attendance from it. Raising a sign-in alert now is the second
   * card about the same phone that `supersedeLoginAlert` exists to remove, and it would
   * come back every evening, when the same two sign in again to check out.
   */
  const { rows: recorded } = await client.query<{ data: Partial<AlertData> | null }>(
    `SELECT data FROM notifications
      WHERE dedupe_key = $1 AND kind = 'shared_device_punch'
      LIMIT 1`,
    [punchAlertKey(login.today, login.deviceHash)],
  );
  const punched = namedIn(recorded[0]?.data);
  if (incoming.every((person) => punched.has(person.userId))) return null;

  const joined = incoming.some((person) => !known.has(person.userId));
  for (const person of incoming) known.set(person.userId, person);

  const list = [...known.values()];

  const created = await storeOwnerNotification(client, {
    kind: 'shared_device_login',
    dedupeKey,
    title: sharedDeviceLoginPush(list.length).title,
    body: `${nameList(list.map((p) => p.name))} signed in on the same phone, one after another.`,
    data: { workDate: login.today, device: deviceLabel(login.deviceHash), people: list },
    renotify: joined,
  });

  return joined || created ? sharedDeviceLoginPush(list.length) : null;
}
