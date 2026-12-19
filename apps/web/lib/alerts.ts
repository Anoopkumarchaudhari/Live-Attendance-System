import type { NavIconName } from '../components/console/NavIcons';
import { areaOf } from './delegateNav';
import { formatDate } from './dates';

/**
 * What each dashboard puts under "Alerts", in the order somebody should deal with it.
 *
 * THE RULES ARE HERE AND NOT IN THE PANEL because the failure is silent both ways: a
 * lapsed domain sorted under "a holiday on Friday" is an alert nobody saw, and neither a
 * type nor a screenshot would notice. The panel only draws the list it is handed.
 *
 * AN ALERT IS A DOOR. Every one names the screen that settles it and opens it; one that
 * cannot be acted on from here is a fact, and belongs in a tile.
 *
 * NOTHING AT ZERO. A panel that always lists ten things, seven of them "0", trains
 * people to stop reading it.
 */

/**
 * urgent  something is already broken or will be within days
 * soon    waiting on this person
 * info    worth knowing; nothing happens if it is ignored
 */
export type AlertLevel = 'urgent' | 'soon' | 'info';

export interface DashAlert {
  key: string;
  level: AlertLevel;
  icon: NavIconName;
  title: string;
  detail: string;
  href: string;
  /** The word on the link: where it goes. */
  action: string;
}

const RANK: Record<AlertLevel, number> = { urgent: 0, soon: 1, info: 2 };

/** Most pressing first; within a level, the order the rules below were written in. */
function ranked(alerts: DashAlert[]): DashAlert[] {
  return alerts
    .map((alert, index) => ({ alert, index }))
    .sort((a, b) => RANK[a.alert.level] - RANK[b.alert.level] || a.index - b.index)
    .map(({ alert }) => alert);
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "expires in 6 days", "expired yesterday" — the Subscriptions screen's own wording. */
export function expiryWords(daysLeft: number): string {
  if (daysLeft < -1) return `expired ${-daysLeft} days ago`;
  if (daysLeft === -1) return 'expired yesterday';
  if (daysLeft === 0) return 'expires today';
  if (daysLeft === 1) return 'expires tomorrow';
  return `expires in ${daysLeft} days`;
}

/** "today", "tomorrow", "in 4 days". */
export function awayWords(daysAway: number): string {
  if (daysAway <= 0) return 'today';
  if (daysAway === 1) return 'tomorrow';
  return `in ${daysAway} days`;
}

/** Inside this many days an unrenewed subscription is urgent rather than coming up. */
const URGENT_DAYS = 7;
/** A holiday further off than this is on the calendar, not in the alerts. */
const HOLIDAY_DAYS = 7;

// ---------------------------------------------------------------------------
// The owner
// ---------------------------------------------------------------------------

export interface NeedsYouData {
  pendingJoins: number;
  pendingLeave: number;
  lateNoReason: number;
  deviceAlerts: number;
  /** Null when the caller may not see money. */
  unsetSalary: number | null;
}

/** Null in a field means "not yours to see", which is not the same as none. */
export interface AttentionData {
  photoRequests: number | null;
  checkoutAnswers: number | null;
  subscriptions: {
    expired: number;
    dueSoon: number;
    next: {
      id: string;
      name: string;
      expiryDate: string;
      daysLeft: number;
      autoRenew: boolean;
    }[];
  } | null;
  holidays: { date: string; name: string; daysAway: number }[];
}

/**
 * @param areas The screens this account may open, or null for an owner. An alert whose
 *   screen is not among them is dropped: it would lead to a refusal, and it is not this
 *   person's to settle.
 */
export function ownerAlerts(
  needs: NeedsYouData,
  attention: AttentionData,
  areas: readonly string[] | null,
): DashAlert[] {
  const alerts: DashAlert[] = [];

  for (const sub of attention.subscriptions?.next ?? []) {
    const late = sub.daysLeft < 0;
    const close = sub.daysLeft <= URGENT_DAYS;
    alerts.push({
      key: `subscription-${sub.id}`,
      level: late || (close && !sub.autoRenew) ? 'urgent' : close || !sub.autoRenew ? 'soon' : 'info',
      icon: 'subscriptions',
      title: `${sub.name} ${expiryWords(sub.daysLeft)}`,
      detail: late
        ? `Ran out on ${formatDate(sub.expiryDate)}. Renew it, or record the new date.`
        : sub.autoRenew
          ? `Renews by itself on ${formatDate(sub.expiryDate)}. Check the card on file.`
          : `Paid up until ${formatDate(sub.expiryDate)}. It does not renew by itself.`,
      href: '/owner/subscriptions',
      action: 'Subscriptions',
    });
  }
  const { expired = 0, dueSoon = 0, next = [] } = attention.subscriptions ?? {};
  const unnamed = expired + dueSoon - next.length;
  if (unnamed > 0) {
    alerts.push({
      key: 'subscriptions-more',
      level: 'soon',
      icon: 'subscriptions',
      title: `${plural(unnamed, 'more subscription', 'more subscriptions')} running out`,
      detail: `${expired} expired and ${dueSoon} expiring within a month, in all.`,
      href: '/owner/subscriptions',
      action: 'Subscriptions',
    });
  }

  if (needs.deviceAlerts > 0) {
    alerts.push({
      key: 'device',
      level: 'urgent',
      icon: 'announcements',
      title: plural(needs.deviceAlerts, 'device alert', 'device alerts'),
      detail: 'One phone was used for several accounts.',
      href: '/owner/announcements',
      action: 'Notifications',
    });
  }
  if (needs.pendingJoins > 0) {
    alerts.push({
      key: 'joins',
      level: 'soon',
      icon: 'requests',
      title: `${plural(needs.pendingJoins, 'person', 'people')} waiting to join`,
      detail: 'They cannot check in until you approve them.',
      href: '/owner/requests',
      action: 'Requests',
    });
  }
  if (needs.pendingLeave > 0) {
    alerts.push({
      key: 'leave',
      level: 'soon',
      icon: 'requests',
      title: plural(needs.pendingLeave, 'leave request', 'leave requests'),
      detail: 'Waiting for your decision.',
      href: '/owner/requests',
      action: 'Requests',
    });
  }
  if (attention.photoRequests) {
    alerts.push({
      key: 'photos',
      level: 'soon',
      icon: 'requests',
      title: plural(attention.photoRequests, 'photo change', 'photo changes'),
      detail: 'Waiting for your approval.',
      href: '/owner/requests',
      action: 'Requests',
    });
  }
  if (attention.checkoutAnswers) {
    alerts.push({
      key: 'checkouts',
      level: 'soon',
      icon: 'attendance',
      title: plural(attention.checkoutAnswers, 'missing check-out', 'missing check-outs'),
      detail: 'They have said when they left. Accept the time or correct it.',
      href: '/owner/attendance',
      action: 'Attendance',
    });
  }
  if (needs.unsetSalary) {
    alerts.push({
      key: 'salary',
      level: 'soon',
      icon: 'employees',
      title: `${plural(needs.unsetSalary, 'employee has', 'employees have')} no salary set`,
      detail: 'Payroll cannot be worked out for them.',
      href: '/owner/employees',
      action: 'Employees',
    });
  }
  if (needs.lateNoReason > 0) {
    alerts.push({
      key: 'late',
      level: 'info',
      icon: 'attendance',
      title: `${plural(needs.lateNoReason, 'person', 'people')} late today`,
      detail: 'No reason given yet.',
      href: '/owner/attendance',
      action: 'Attendance',
    });
  }
  const holiday = attention.holidays[0];
  if (holiday && holiday.daysAway <= HOLIDAY_DAYS) {
    alerts.push({
      key: 'holiday',
      level: 'info',
      icon: 'holidays',
      title: `${holiday.name} ${holiday.daysAway <= 1 ? 'is ' : ''}${awayWords(holiday.daysAway)}`,
      detail: `Holiday on ${formatDate(holiday.date)}.`,
      href: '/owner/holidays',
      action: 'Holidays',
    });
  }

  return ranked(
    areas === null
      ? alerts
      : alerts.filter((alert) => areas.includes(areaOf(alert.href) ?? '')),
  );
}

// ---------------------------------------------------------------------------
// The employee
// ---------------------------------------------------------------------------

export interface EmployeeAlertInput {
  today: string;
  /** Working today, with no check-in and no leave: the one thing to do right now. */
  notCheckedIn: boolean;
  pendingLeave: { id: string; fromDate: string; toDate: string }[];
  decidedLeave: { id: string; fromDate: string; toDate: string; status: string }[];
  upcomingHolidays: { date: string; name: string; daysAway: number }[];
  /** From /me/notices. Absent until it has loaded. */
  notices: {
    unread: number;
    announcement: { title: string } | null;
    checkoutAsk?: { workDate: string } | null;
  } | null;
}

/** "12-12-2026", or "12-12-2026 to 14-12-2026". */
export function spanWords(from: string, to: string): string {
  return from === to ? formatDate(from) : `${formatDate(from)} to ${formatDate(to)}`;
}

export function employeeAlerts(input: EmployeeAlertInput): DashAlert[] {
  const alerts: DashAlert[] = [];
  const { notices } = input;

  if (notices?.checkoutAsk) {
    alerts.push({
      key: 'checkout',
      level: 'urgent',
      icon: 'attendance',
      title: `What time did you leave on ${formatDate(notices.checkoutAsk.workDate)}?`,
      detail: 'No check-out was recorded that day. Tell your employer the time.',
      href: '/employee/attendance',
      action: 'Answer',
    });
  }
  if (input.notCheckedIn) {
    alerts.push({
      key: 'checkin',
      level: 'soon',
      icon: 'live',
      title: 'You have not checked in today',
      detail: 'Check in when you reach work, so today is counted.',
      href: '/employee/live',
      action: 'Live',
    });
  }
  if (notices?.announcement) {
    alerts.push({
      key: 'announcement',
      level: 'urgent',
      icon: 'announcements',
      title: notices.announcement.title,
      detail: 'An urgent notice from your employer.',
      href: '/employee/announcements',
      action: 'Read',
    });
  }
  // The urgent one above is already counted in `unread`; what is left is the rest.
  const others = (notices?.unread ?? 0) - (notices?.announcement ? 1 : 0);
  if (others > 0) {
    alerts.push({
      key: 'unread',
      level: 'soon',
      icon: 'announcements',
      title: plural(others, 'unread notification', 'unread notifications'),
      detail: 'From your employer.',
      href: '/employee/announcements',
      action: 'Notifications',
    });
  }
  for (const leave of input.decidedLeave) {
    const approved = leave.status === 'approved';
    alerts.push({
      key: `decided-${leave.id}`,
      level: approved ? 'info' : 'soon',
      icon: 'requests',
      title: approved ? 'Your leave was approved' : 'Your leave was not approved',
      detail: spanWords(leave.fromDate, leave.toDate),
      href: '/employee/live',
      action: 'Live',
    });
  }
  for (const leave of input.pendingLeave) {
    alerts.push({
      key: `pending-${leave.id}`,
      level: 'info',
      icon: 'requests',
      title: 'Your leave request is waiting',
      detail: `${spanWords(leave.fromDate, leave.toDate)}. Your employer has not decided yet.`,
      href: '/employee/live',
      action: 'Live',
    });
  }
  const holiday = input.upcomingHolidays[0];
  if (holiday && holiday.daysAway <= HOLIDAY_DAYS) {
    alerts.push({
      key: 'holiday',
      level: 'info',
      icon: 'holidays',
      title: `${holiday.name} ${holiday.daysAway <= 1 ? 'is ' : ''}${awayWords(holiday.daysAway)}`,
      detail: `Holiday on ${formatDate(holiday.date)}.`,
      href: '/employee/holidays',
      action: 'Holidays',
    });
  }

  return ranked(alerts);
}
