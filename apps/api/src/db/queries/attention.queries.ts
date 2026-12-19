import type { PoolClient } from 'pg';
import { SUBSCRIPTION_DUE_SOON_DAYS, type DelegateArea } from '@liveattendance/shared';

/**
 * What the owner dashboard says is waiting or running out, beyond the five queues in
 * `fetchNeedsYou` — and what its calendar marks on a date besides attendance.
 *
 * EACH PART BELONGS TO A SCREEN, AND IS NULL FOR A DELEGATE WHO WAS NOT GIVEN IT. The
 * dashboard is one permission and Subscriptions is another: a delegate granted only the
 * dashboard must not learn from it what the company pays for. Decided here, on the
 * server, so there is nothing in the response for a stylesheet to hide badly. Null and
 * zero stay different answers — "not yours to see" and "nothing waiting".
 *
 * Nothing here names a company: every caller is inside `withTenant`, and RLS supplies it.
 */

/** May this caller see that screen? An owner has no permission list, and always may. */
export type Sees = (area: DelegateArea) => boolean;

export interface DueSubscription {
  id: string;
  name: string;
  expiryDate: string;
  /** Whole days from the company's today. Negative once it has run out. */
  daysLeft: number;
  autoRenew: boolean;
}

export interface Attention {
  /** Photo changes waiting for a decision. Null without Requests. */
  photoRequests: number | null;
  /** "I left at six" — answers to a missing check-out, undecided. Null without Attendance. */
  checkoutAnswers: number | null;
  /** Null without Subscriptions. */
  subscriptions: {
    expired: number;
    dueSoon: number;
    /** The few nearest to (or furthest past) their date, the most urgent first. */
    next: DueSubscription[];
  } | null;
  /** The next few holidays from today on, so a quiet office is not a surprise. */
  holidays: { date: string; name: string; daysAway: number }[];
}

/** How many subscriptions the panel names before it says "and 3 more". */
const NAMED = 4;

export async function fetchAttention(
  client: PoolClient,
  today: string,
  sees: Sees,
): Promise<Attention> {
  const { rows: counts } = await client.query<{ photos: string; answers: string }>(
    `SELECT
       (SELECT count(*) FROM photo_change_requests WHERE status = 'pending')  AS photos,
       (SELECT count(*) FROM checkout_claims
         WHERE status = 'pending' AND claimed_out IS NOT NULL)                AS answers`,
  );

  /*
   * ONE QUERY FOR THE NAMES AND BOTH COUNTS: the window functions are computed over
   * everything the WHERE matched, before the LIMIT, so a company with thirty lapsed
   * services still says thirty. Never `password_enc` — see subscriptions.queries.ts.
   */
  const subscriptions = sees('subscriptions')
    ? (
        await client.query<{
          id: string;
          name: string;
          expiry_date: string;
          days_left: number;
          auto_renew: boolean;
          expired: string;
          total: string;
        }>(
          `SELECT s.id, s.name, s.expiry_date::text AS expiry_date,
                  (s.expiry_date - $1::date) AS days_left, s.auto_renew,
                  count(*) FILTER (WHERE s.expiry_date < $1::date) OVER () AS expired,
                  count(*) OVER ()                                         AS total
             FROM subscriptions s
            WHERE s.expiry_date <= $1::date + $2::int
            ORDER BY s.expiry_date, s.name, s.id
            LIMIT $3`,
          [today, SUBSCRIPTION_DUE_SOON_DAYS, NAMED],
        )
      ).rows
    : null;

  const { rows: holidays } = await client.query<{
    date: string;
    name: string;
    days_away: number;
  }>(
    `SELECT holiday_date::text AS date, name, (holiday_date - $1::date) AS days_away
       FROM holidays
      WHERE holiday_date >= $1::date
      ORDER BY holiday_date
      LIMIT 3`,
    [today],
  );

  const expired = Number(subscriptions?.[0]?.expired ?? 0);
  const total = Number(subscriptions?.[0]?.total ?? 0);

  return {
    photoRequests: sees('requests') ? Number(counts[0]?.photos ?? 0) : null,
    checkoutAnswers: sees('attendance') ? Number(counts[0]?.answers ?? 0) : null,
    subscriptions: subscriptions && {
      expired,
      dueSoon: total - expired,
      next: subscriptions.map((row) => ({
        id: row.id,
        name: row.name,
        expiryDate: row.expiry_date,
        daysLeft: Number(row.days_left),
        autoRenew: row.auto_renew,
      })),
    },
    holidays: holidays.map((row) => ({
      date: row.date,
      name: row.name,
      daysAway: Number(row.days_away),
    })),
  };
}

/**
 * The subscriptions that run out on a date the calendar is showing.
 *
 * Bounded by the period AND by a ceiling: a year of a company with monthly services is
 * tens of rows, and the ceiling is there only so a data-entry accident cannot turn a
 * thirty-second refresh into a download.
 */
export async function fetchRenewalDates(
  client: PoolClient,
  from: string,
  to: string,
): Promise<{ date: string; name: string; autoRenew: boolean }[]> {
  const { rows } = await client.query<{ date: string; name: string; auto_renew: boolean }>(
    `SELECT expiry_date::text AS date, name, auto_renew
       FROM subscriptions
      WHERE expiry_date BETWEEN $1 AND $2
      ORDER BY expiry_date, name
      LIMIT 200`,
    [from, to],
  );
  return rows.map((row) => ({ date: row.date, name: row.name, autoRenew: row.auto_renew }));
}

export interface LatestArrival {
  id: string;
  name: string;
  department: string | null;
  firstIn: string;
  isLate: boolean;
}

/** The last few people through the door today, newest first. */
export async function fetchLatestArrivals(
  client: PoolClient,
  today: string,
): Promise<LatestArrival[]> {
  const { rows } = await client.query<{
    id: string;
    name: string;
    department: string | null;
    first_in: Date;
    is_late: boolean;
  }>(
    `SELECT u.id, u.name, u.department, a.first_in, a.is_late
       FROM attendance a
       JOIN users u ON u.id = a.user_id
      WHERE a.work_date = $1 AND a.first_in IS NOT NULL AND u.status = 'approved'
      ORDER BY a.first_in DESC, u.name
      LIMIT 6`,
    [today],
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    department: row.department,
    firstIn: new Date(row.first_in).toISOString(),
    isLate: row.is_late,
  }));
}
