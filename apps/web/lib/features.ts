import type { Feature } from '../components/console/dashboard/FeatureHub';
import { awayWords, type AttentionData, type NeedsYouData } from './alerts';
import { formatDate, formatHhMm, formatWorkedHours } from './dates';
import { permittedNav } from './delegateNav';
import { formatMoney } from './money';
import { compact } from './monthCalendar';

/**
 * The line under each screen's name on the two dashboards.
 *
 * ONE FACT EACH, FROM FIGURES THE DASHBOARD ALREADY HAS. No tile asks the server for its
 * own number: fifteen small requests to draw a menu is how a home page becomes the
 * slowest screen in the product. Where nothing is known the line says what the screen is
 * for, so no tile is ever a bare name.
 */

export interface OwnerFacts {
  /** The screens this account may open, or null for an owner. */
  areas: readonly string[] | null;
  now: { headcount: number; live: number; late: number };
  workdayStart: string | null;
  needsYou: NeedsYouData;
  attention: AttentionData;
  /** Net payable over the period, or null when money is not this caller's to see. */
  net: string | null;
}

export function ownerFeatures(facts: OwnerFacts): Feature[] {
  const { needsYou, attention, now } = facts;
  const waiting = needsYou.pendingJoins + needsYou.pendingLeave + (attention.photoRequests ?? 0);
  const subs = attention.subscriptions;
  const holiday = attention.holidays[0];

  const subscriptionNote = !subs
    ? 'Renewals and logins'
    : [
        subs.expired > 0 ? `${subs.expired} expired` : '',
        subs.dueSoon > 0 ? `${subs.dueSoon} expiring soon` : '',
      ]
        .filter(Boolean)
        .join(' · ') || 'Nothing expiring soon';

  const features: Feature[] = [
    {
      href: '/owner/live',
      label: 'Live',
      icon: 'live',
      note: `${compact(now.live)} working now`,
    },
    {
      href: '/owner/attendance',
      label: 'Attendance',
      icon: 'attendance',
      note: attention.checkoutAnswers
        ? `${attention.checkoutAnswers} ${attention.checkoutAnswers === 1 ? 'check-out' : 'check-outs'} to settle`
        : `${compact(now.late)} late today`,
      attention: Boolean(attention.checkoutAnswers),
    },
    {
      href: '/owner/requests',
      label: 'Requests',
      icon: 'requests',
      note: waiting > 0 ? `${compact(waiting)} waiting for you` : 'Nothing waiting',
      attention: waiting > 0,
    },
    {
      href: '/owner/employees',
      label: 'Employees',
      icon: 'employees',
      note: needsYou.unsetSalary
        ? `${compact(needsYou.unsetSalary)} without a salary`
        : `${compact(now.headcount)} on the roster`,
      attention: Boolean(needsYou.unsetSalary),
    },
    {
      href: '/owner/salary',
      label: 'Payroll',
      icon: 'salary',
      note: facts.net === null ? 'Salaries and slips' : `${formatMoney(facts.net)} payable`,
    },
    {
      href: '/owner/subscriptions',
      label: 'Subscriptions',
      icon: 'subscriptions',
      note: subscriptionNote,
      attention: Boolean(subs && subs.expired + subs.dueSoon > 0),
    },
    {
      href: '/owner/holidays',
      label: 'Holidays',
      icon: 'holidays',
      note: holiday ? `${holiday.name}, ${awayWords(holiday.daysAway)}` : 'None planned',
    },
    {
      href: '/owner/announcements',
      label: 'Notifications',
      icon: 'announcements',
      note:
        needsYou.deviceAlerts > 0
          ? `${needsYou.deviceAlerts} device ${needsYou.deviceAlerts === 1 ? 'alert' : 'alerts'}`
          : 'Write to your staff',
      attention: needsYou.deviceAlerts > 0,
    },
    {
      href: '/owner/leaderboard',
      label: 'Leaderboard',
      icon: 'leaderboard',
      note: 'Rankings and awards',
    },
    {
      href: '/owner/rules',
      label: 'Rules',
      icon: 'rules',
      note: facts.workdayStart
        ? `Shift starts ${formatHhMm(facts.workdayStart)}`
        : 'Shift, leave and overtime',
    },
    { href: '/owner/offer-letter', label: 'Offer letter', icon: 'offerLetter', note: 'Write and print' },
    {
      href: '/owner/leaving-letter',
      label: 'Leaving letter',
      icon: 'leavingLetter',
      note: 'Write and print',
    },
    { href: '/owner/permissions', label: 'Permissions', icon: 'permissions', note: 'Who else may look' },
    { href: '/owner/profile', label: 'Profile', icon: 'profile', note: 'You and the company' },
  ];

  return permittedNav(features, facts.areas ?? undefined);
}

export interface EmployeeFacts {
  liveStatus: string | null;
  shiftStart: string | null;
  workedMinutes: number;
  lateDays: number;
  payable: string | null;
  unread: number;
  nextHoliday: { name: string; date: string; daysAway: number } | null;
}

const LIVE_NOTE: Record<string, string> = {
  live: 'You are checked in',
  checked_out: 'Checked out for today',
  leave: 'On leave today',
};

export function employeeFeatures(facts: EmployeeFacts): Feature[] {
  const { nextHoliday } = facts;
  return [
    {
      href: '/employee/live',
      label: 'Live',
      icon: 'live',
      note: LIVE_NOTE[facts.liveStatus ?? ''] ?? 'Check in, or ask for leave',
    },
    {
      href: '/employee/attendance',
      label: 'Attendance',
      icon: 'attendance',
      note:
        facts.lateDays > 0
          ? `${facts.lateDays} late ${facts.lateDays === 1 ? 'day' : 'days'}`
          : `${formatWorkedHours(facts.workedMinutes)} hours worked`,
    },
    {
      href: '/employee/salary',
      label: 'Payroll',
      icon: 'salary',
      note: facts.payable === null ? 'Salary not set yet' : `${formatMoney(facts.payable)} so far`,
    },
    {
      href: '/employee/announcements',
      label: 'Notifications',
      icon: 'announcements',
      note: facts.unread > 0 ? `${facts.unread} unread` : 'All read',
      attention: facts.unread > 0,
    },
    {
      href: '/employee/holidays',
      label: 'Holidays',
      icon: 'holidays',
      note: nextHoliday
        ? nextHoliday.daysAway <= 30
          ? `${nextHoliday.name}, ${awayWords(nextHoliday.daysAway)}`
          : `${nextHoliday.name}, ${formatDate(nextHoliday.date)}`
        : 'None planned',
    },
    {
      href: '/employee/rules',
      label: 'Rules',
      icon: 'rules',
      note: facts.shiftStart ? `Shift starts ${formatHhMm(facts.shiftStart)}` : 'Shift and leave',
    },
    { href: '/employee/profile', label: 'Profile', icon: 'profile', note: 'Your details and photo' },
  ];
}
