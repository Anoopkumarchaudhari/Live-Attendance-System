import webpush, { WebPushError } from 'web-push';
import type { PoolClient } from 'pg';
import type { LiveTopic } from '@liveattendance/shared';
import type { Env } from '../env.js';

/**
 * Web Push — the notification that arrives while the app is closed.
 *
 * WHY THIS EXISTS AT ALL. Everything cross-person in this product was a database row and
 * a polled badge: an employee files leave, `/owner/requests/count` goes up, and the owner
 * discovers it whenever they next open the console. For somebody whose phone is in their
 * pocket that is not a notification, it is a number waiting to be found. This is the one
 * channel that reaches a device nobody is currently looking at.
 *
 * SHAPED LIKE mail.service.ts, DELIBERATELY. A factory that reads config and returns a
 * sender, plus a set of exported message builders with no I/O in them. Two consequences
 * that are worth the symmetry: the templates are testable without a network, and the
 * "not configured" case is one branch here rather than a truthiness check at every call
 * site. Push carries that further than mail does — the mailer degrades to a log line in
 * development, whereas this degrades to a log line whenever no keypair has been
 * generated, in production included. See VAPID_PUBLIC_KEY in env.ts for why.
 *
 * EVERY SEND IS BEST-EFFORT AND MUST BE CALLED AFTER THE WORK IT DESCRIBES HAS COMMITTED.
 * `notify` never rejects — it logs and returns — because the alternative is a leave
 * request that 500s on a device whose browser vendor is having a bad afternoon. The
 * database row is the record; this is a courtesy on top of it.
 */

/** What lands on the lock screen. Kept small: the encrypted payload cap is ~4KB. */
export interface PushMessage {
  title: string;
  body: string;
  /**
   * Root-relative, and opened by `notificationclick` in the service worker. The whole
   * value of a notification over a badge is that tapping it lands on the screen that
   * answers it, rather than on whatever the app happened to be showing.
   */
  url: string;
  /**
   * The COLLAPSE KEY. A second notification with the same tag REPLACES the first on the
   * device instead of stacking beside it.
   *
   * It is load-bearing rather than tidy. Three employees filing leave before an owner
   * picks up their phone should be one line that says what is waiting, not three
   * identical rows to dismiss one at a time — and the badge underneath is a count
   * either way. Tags are therefore per-KIND, not per-event.
   */
  tag: string;
  /**
   * Which part of an OPEN console this makes stale — see live.service.ts.
   *
   * Never sent to the device: `deliver` below writes the payload out field by field, so
   * this stays on the server. It is here, on the message, because the two facts are
   * decided together — whoever writes "Priya asked for leave" is the one who knows that
   * it is the Requests queue that just changed.
   */
  topic: LiveTopic;
}

export interface Push {
  /** False when no keypair is configured; every notify becomes a logged no-op. */
  readonly enabled: boolean;
  /** The VAPID public key the browser needs to subscribe. '' when disabled. */
  readonly publicKey: string;
  /** Deliver to every device belonging to these users. Never rejects. */
  notify(companyId: string, userIds: readonly string[], message: PushMessage): Promise<void>;
  /** Deliver to every device belonging to the company's owner. Never rejects. */
  notifyOwner(companyId: string, message: PushMessage): Promise<void>;
}

/**
 * How long a push service holds a message for a device that is switched off or out of
 * signal. Everything sent here is about a decision somebody is waiting on, so a day is
 * the honest window: still worth reading tomorrow morning, and stale by the day after.
 */
const TTL_SECONDS = 24 * 60 * 60;

/** Bodies are truncated rather than rejected — a clipped sentence beats no notification. */
const MAX_BODY = 300;

interface Row {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

interface Deps {
  /**
   * The 'system' database context, passed in rather than a pool of our own.
   *
   * It has to be `withCompany` and not `withTenant`: a send reads the RECIPIENT's rows
   * while the caller is somebody else entirely — the employee who filed the leave — and
   * prunes dead endpoints belonging to a person who is making no request at all. That is
   * what the system context is for, and `self_or_sender` on the table admits it.
   */
  withCompany<T>(companyId: string, fn: (client: PoolClient) => Promise<T>): Promise<T>;
  log(message: string, meta?: Record<string, unknown>): void;
}

export function createPush(env: Env, deps: Deps): Push {
  const configured =
    env.VAPID_PUBLIC_KEY.length > 0 &&
    env.VAPID_PRIVATE_KEY.length > 0 &&
    env.VAPID_SUBJECT.length > 0;

  if (!configured) {
    return {
      enabled: false,
      publicKey: '',
      async notify(_companyId, userIds, message) {
        deps.log(`[push:off] to=${userIds.length} device-owners ${JSON.stringify(message.title)}`);
      },
      async notifyOwner(_companyId, message) {
        deps.log(`[push:off] to=owner ${JSON.stringify(message.title)}`);
      },
    };
  }

  webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);

  /**
   * Deliver, then reconcile the table with what the push services said.
   *
   * PRUNING IS NOT HOUSEKEEPING, it is the only way this table stays correct. A browser
   * discards a subscription whenever its cache is cleared, the permission is revoked, or
   * the app is uninstalled, and it tells nobody. The push service answers 404 or 410 for
   * the dead endpoint, and that response IS the notification that the row is garbage.
   * Without this, every send to a long-departed phone costs a request, forever.
   *
   * 403 is NOT pruned here even though it is also terminal, and the distinction matters:
   * it means the signature did not match the key the subscription was created with, which
   * in practice means somebody rotated VAPID_PRIVATE_KEY. Deleting on 403 would silently
   * empty the whole table on the first send after a typo in the env file. It is logged
   * loudly instead, so the cause is visible while the rows are still there.
   */
  async function deliver(companyId: string, rows: Row[], message: PushMessage): Promise<void> {
    if (rows.length === 0) return;

    const payload = JSON.stringify({
      title: message.title,
      body: message.body.length > MAX_BODY ? `${message.body.slice(0, MAX_BODY - 1)}…` : message.body,
      url: message.url,
      tag: message.tag,
    });

    const outcomes = await Promise.all(
      rows.map(async (row) => {
        try {
          await webpush.sendNotification(
            { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
            payload,
            {
              TTL: TTL_SECONDS,
              // 'high' is what asks the device to wake and draw it now rather than
              // batching it into the next time the radio happens to be up. Everything
              // sent from here is somebody waiting on somebody else.
              urgency: 'high',
            },
          );
          return { id: row.id, dead: false };
        } catch (err) {
          const status = err instanceof WebPushError ? err.statusCode : 0;
          if (status === 403) {
            deps.log(
              'push rejected the VAPID signature (403). VAPID_PRIVATE_KEY probably no ' +
                'longer matches the key these subscriptions were created with.',
              { endpoint: row.endpoint },
            );
          }
          return { id: row.id, dead: status === 404 || status === 410 };
        }
      }),
    );

    const dead = outcomes.filter((o) => o.dead).map((o) => o.id);
    const live = outcomes.filter((o) => !o.dead).map((o) => o.id);

    await deps.withCompany(companyId, async (client) => {
      if (dead.length > 0) {
        await client.query(`DELETE FROM push_subscriptions WHERE id = ANY($1::uuid[])`, [dead]);
      }
      if (live.length > 0) {
        await client.query(
          `UPDATE push_subscriptions SET last_used_at = now() WHERE id = ANY($1::uuid[])`,
          [live],
        );
      }
    });
  }

  async function send(
    companyId: string,
    load: (client: PoolClient) => Promise<Row[]>,
    message: PushMessage,
  ): Promise<void> {
    try {
      const rows = await deps.withCompany(companyId, load);
      await deliver(companyId, rows, message);
    } catch (err) {
      // Swallowed by design. The caller's work has already committed; a push failure
      // must not turn a saved leave request into an error the employee re-submits.
      deps.log('push notification failed', { err: String(err), title: message.title });
    }
  }

  return {
    enabled: true,
    publicKey: env.VAPID_PUBLIC_KEY,

    async notify(companyId, userIds, message) {
      if (userIds.length === 0) return;
      await send(
        companyId,
        async (client) => {
          const { rows } = await client.query<Row>(
            `SELECT id, endpoint, p256dh, auth
               FROM push_subscriptions
              WHERE user_id = ANY($1::uuid[])`,
            [[...userIds]],
          );
          return rows;
        },
        message,
      );
    },

    async notifyOwner(companyId, message) {
      await send(
        companyId,
        async (client) => {
          // Joined rather than resolved in two steps: there is exactly one owner per
          // company (0001's partial unique index enforces it), so this is a lookup, not
          // a fan-out that happens to have one member.
          const { rows } = await client.query<Row>(
            `SELECT s.id, s.endpoint, s.p256dh, s.auth
               FROM push_subscriptions s
               JOIN users u ON u.id = s.user_id
              WHERE u.role = 'owner' AND u.status = 'approved'`,
          );
          return rows;
        },
        message,
      );
    },
  };
}

// ---------------------------------------------------------------------------
// The messages themselves
// ---------------------------------------------------------------------------
//
// Pure functions with no I/O, exactly as in mail.service.ts, so the wording is testable
// and every notification the product can send is readable in one place.
//
// TWO RULES RUN THROUGH ALL OF THEM.
//
//   THE TITLE SAYS WHO AND WHAT. A notification is read at arm's length on a lock screen
//   and most are never expanded, so "Priya asked for leave" has to work as the entire
//   message. "New request" does not — it costs an unlock to learn anything.
//
//   NOTHING CONFIDENTIAL IN THE BODY. These render on a locked device that may be face
//   up on a desk, so a salary figure, an Aadhaar fragment or the text of a rejection
//   reason must never appear. Names and dates are already on the roster everyone sees.

/**
 * STILL CHECKED IN, LONG AFTER A FULL DAY. To the employee.
 *
 * The cheapest part of the whole overtime feature and the most effective. A day with a
 * check-in and no check-out is indistinguishable from a night shift, and no amount of
 * cleverness downstream can separate them — but most people who forget will check out
 * the moment they are asked, and a check-out at 18:30 is a day with no ambiguity left in
 * it at all. Every one of these that lands is a question the owner never has to answer.
 *
 * DELIBERATELY NOT AN ACCUSATION. Somebody genuinely working late gets this too, and for
 * them it is a courtesy rather than a correction, so the wording assumes nothing.
 */
export function stillCheckedInPush(hours: string): PushMessage {
  return {
    title: 'Still at work?',
    body: `You have been checked in for ${hours}. If you have left, check out now so your day is recorded correctly.`,
    url: '/employee/live',
    tag: 'checkout-reminder',
    topic: 'attendance',
  };
}

/** Arrived late, checked in, and has not said why (0047). To the employee, twice at most. */
export function lateReasonPush(): PushMessage {
  return {
    title: 'Why were you late?',
    body: 'Your check-in is saved. Open the app and write the reason.',
    url: '/employee/live',
    tag: 'late-reason',
    topic: 'attendance',
  };
}

/**
 * THE MORNING AFTER. To the owner, once, with a count.
 *
 * A count rather than a list of names: this is the notification that gets somebody to
 * open the screen, and the screen is where the names belong. Naming people on a lock
 * screen also says "these three did something wrong", which is precisely the reading the
 * whole design is trying to avoid — half of them worked late.
 */
export function daysNeedReviewPush(count: number): PushMessage {
  return {
    title: count === 1 ? '1 day had no check-out' : `${count} days had no check-out`,
    body: 'Open Attendance to say whether they left at the usual time or worked on.',
    url: '/owner/attendance',
    tag: 'owner-attendance-review',
    topic: 'attendance',
  };
}

/**
 * THE OWNER IS ASKING. To the employee whose day has no ending.
 *
 * This is the one that moves the question to the person who can answer it. The owner was
 * not there at 01:00; the employee was.
 */
export function checkoutAskedPush(workDate: string): PushMessage {
  return {
    title: 'What time did you leave?',
    body: `Your ${workDate} has no check-out. Open the app and say when you finished.`,
    url: '/employee/attendance',
    tag: 'my-checkout-claim',
    topic: 'attendance',
  };
}

/** The owner has decided on a claimed leaving time. To the employee who claimed it. */
export function checkoutClaimDecidedPush(
  status: 'approved' | 'rejected',
  workDate: string,
): PushMessage {
  return {
    title:
      status === 'approved'
        ? 'Your leaving time was accepted'
        : 'Your leaving time was not accepted',
    body: `${workDate}. Open the app to see the day as it now stands.`,
    url: '/employee/attendance',
    tag: 'my-checkout-claim',
    topic: 'attendance',
  };
}

/**
 * The owner has corrected what a day counts as. To the employee whose day it is.
 *
 * THE NEW STATUS IS NOT IN IT, deliberately. "You were marked absent" on a lock screen
 * lying face up on a desk is exactly the kind of thing the rule above keeps out of a
 * notification; the date is enough to get somebody to open the app, and the app is
 * where the status, the reason and who decided it are shown together.
 */
export function attendanceCorrectedPush(workDate: string): PushMessage {
  return {
    title: 'Your attendance was corrected',
    body: `${workDate}. Open the app to see the day as it now stands, and why.`,
    url: '/employee/attendance',
    tag: 'my-attendance-correction',
    topic: 'attendance',
  };
}

/** An employee has answered "what time did you leave?". To the owner. */
export function checkoutClaimAnsweredPush(employeeName: string, workDate: string): PushMessage {
  return {
    title: `${employeeName} said when they left`,
    body: `${workDate}. Open Attendance to accept or reject it.`,
    url: '/owner/attendance',
    tag: 'owner-attendance-review',
    topic: 'attendance',
  };
}

/** An employee has filed leave. To the owner. */
export function leaveRequestedPush(
  employeeName: string,
  fromDate: string,
  toDate: string,
): PushMessage {
  const when = fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`;
  return {
    title: `${employeeName} asked for leave`,
    body: `${when}. Open Requests to approve or reject it.`,
    url: '/owner/requests',
    // Shared with the join and photo requests below: all three land on the same screen,
    // and an owner with one of each waiting wants one line about their queue, not three.
    tag: 'owner-requests',
    topic: 'requests',
  };
}

/** The owner has decided. To the employee who asked. */
export function leaveDecidedPush(
  status: 'approved' | 'rejected',
  fromDate: string,
  toDate: string,
): PushMessage {
  const when = fromDate === toDate ? fromDate : `${fromDate} to ${toDate}`;
  return {
    title: status === 'approved' ? 'Your leave was approved' : 'Your leave was not approved',
    // The rejection NOTE is deliberately not quoted — see the note above on what a lock
    // screen is. It is on the screen this opens.
    body: `${when}. Open Live to see the details.`,
    url: '/employee/live',
    tag: 'my-leave',
    topic: 'leave',
  };
}

/** Somebody has asked to join the company. To the owner — the push half of the email. */
export function joinRequestedPush(employeeName: string, companyName: string): PushMessage {
  return {
    title: `${employeeName} asked to join ${companyName}`,
    body: 'They cannot record attendance until you approve it.',
    url: '/owner/requests',
    tag: 'owner-requests',
    topic: 'requests',
  };
}

/** Approved or rejected. To the person who asked. */
export function joinDecidedPush(companyName: string, approved: boolean): PushMessage {
  return approved
    ? {
        title: `You are on the roster at ${companyName}`,
        body: 'Your account is approved. You can record attendance from today.',
        url: '/employee/dashboard',
        tag: 'my-account',
        topic: 'account',
      }
    : {
        title: `Your request to join ${companyName} was not approved`,
        body: 'Open the app to see what to do next.',
        url: '/employee/pending',
        tag: 'my-account',
        topic: 'account',
      };
}

/** An employee wants to replace the photo their punches are matched against. */
export function photoRequestedPush(employeeName: string): PushMessage {
  return {
    title: `${employeeName} asked to change their photo`,
    body: 'Open Requests to approve or reject it.',
    url: '/owner/requests',
    tag: 'owner-requests',
    topic: 'requests',
  };
}

export function photoDecidedPush(
  status: 'approved' | 'rejected',
  /** An uploaded photo (0043): approving it already put it on file. */
  uploaded = false,
): PushMessage {
  if (status === 'approved' && uploaded) {
    return {
      title: 'Your new photo is approved',
      body: 'Attendance now matches against the photo you uploaded.',
      url: '/employee/profile',
      tag: 'my-photo',
      topic: 'profile',
    };
  }
  return status === 'approved'
    ? {
        title: 'You can replace your photo',
        body: 'Open your profile and take a new one. The window closes once you use it.',
        url: '/employee/profile',
        tag: 'my-photo',
        topic: 'profile',
      }
    : {
        title: 'Your photo change was not approved',
        body: 'The photo on file stays as it is. Open your profile for details.',
        url: '/employee/profile',
        tag: 'my-photo',
        topic: 'profile',
      };
}

/**
 * ONE PHONE, SEVERAL ACCOUNTS — attendance recorded. To the owner. See 0032.
 *
 * A COUNT AND NO NAMES, for the reason `daysNeedReviewPush` gives and more strongly
 * here: naming two people on a lock screen beside the word "attendance" reads as an
 * accusation, and half the time they are a worker with no smartphone and the colleague
 * who lent them one. The names are on the screen this opens, where they sit next to the
 * times and the owner can judge.
 *
 * Shares its tag with the sign-in alert below. Both land on the same screen, and in the
 * usual sequence one follows the other by a minute — an owner wants one line that says
 * something is waiting, not two stacked rows about the same phone.
 */
export function sharedDevicePunchPush(people: number): PushMessage {
  return {
    title: `One phone recorded attendance for ${people} people`,
    body: 'Open Notifications to see who and when.',
    url: '/owner/announcements',
    tag: 'owner-device-alerts',
    topic: 'notices',
  };
}

/** One phone, several accounts — signed in one after another. To the owner. */
export function sharedDeviceLoginPush(accounts: number): PushMessage {
  return {
    title: `One phone signed in to ${accounts} accounts`,
    body: 'Open Notifications to see which accounts.',
    url: '/owner/announcements',
    tag: 'owner-device-alerts',
    topic: 'notices',
  };
}

/**
 * A notice has been posted.
 *
 * THE ONLY MESSAGE THAT QUOTES ITS OWN CONTENT, because unlike the others it IS the
 * content — there is no decision behind it to go and read. It is also the only one gated
 * on urgency at the call site: a board where every notice buzzes every phone is a board
 * whose notifications get switched off, and then the urgent one does not arrive either.
 */
export function announcementPush(title: string, body: string, writtenBy: string): PushMessage {
  return {
    title,
    body: `${body}\n— ${writtenBy}`,
    url: '/employee/announcements',
    // Per-notice rather than shared: two urgent notices are two different things to know,
    // and collapsing the second over the first would hide it.
    tag: `announcement:${title}`,
    topic: 'notices',
  };
}
