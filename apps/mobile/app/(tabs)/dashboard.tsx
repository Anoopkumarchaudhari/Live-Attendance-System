import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { useRouter, type Href } from 'expo-router';
import { messageOf } from '../../src/api/errors';
import { useApiData } from '../../src/api/useApiData';
import {
  Banner,
  Button,
  Card,
  Loading,
  MonthSwitcher,
  Screen,
  Small,
  monthName,
} from '../../src/ui/components';
import { formatClock, formatDmy, formatHhMm, formatMoney, formatTime, DAY_STATUS_LABEL } from '../../src/ui/format';
import { Icon, type IconName } from '../../src/ui/icons';
import { useShellNotices } from '../../src/ui/shell';
import { dayTone, LEGEND } from '../../src/ui/status';
import { alpha, colors, fonts, radius, space } from '../../src/ui/theme';

/** GET /me/dashboard (employee.routes.ts), as the website's dashboard reads it. */
interface Dashboard {
  today: string;
  timezone: string;
  from: string;
  to: string;
  todayStatus: {
    dayStatus: string;
    liveStatus: string;
    firstIn: string | null;
    lastOut: string | null;
    workedMinutes: number;
  } | null;
  pendingLeave: { id: string; fromDate: string; toDate: string; leaveType: string }[];
  decidedLeave: { id: string; fromDate: string; toDate: string; status: string }[];
  upcomingHolidays: { date: string; name: string; daysAway: number }[];
  shift: { start: string; fullDayMinutes: number; paidLeavePerMonth: number } | null;
  totals: {
    presentDays: number;
    halfDays: number;
    absentDays: number;
    leaveDays: number;
    paidLeaveDays: number;
    monthlySalary: string | null;
    payable: string | null;
    pfAmount: string | null;
    allowance: string | null;
  };
  calendar: Day[];
}

interface Day {
  date: string;
  dayStatus: string | null;
  unrecorded?: 'absent' | 'leave' | 'before_joining' | 'upcoming' | null;
  isWeekOff: boolean;
  holidayName: string | null;
  firstIn?: string | null;
  workedMinutes?: number;
  overtimeMinutes?: number;
  isLate?: boolean;
}

/**
 * The website's employee dashboard, top to bottom: today, what needs you, the month's
 * calendar, every screen one tap away, then the month in figures.
 */
export default function DashboardScreen() {
  const router = useRouter();
  const { notices } = useShellNotices();
  const [month, setMonth] = useState<string | null>(null);
  const { data, error, loading, reload } = useApiData<Dashboard>(
    month ? `/me/dashboard?period=${month}` : '/me/dashboard',
  );

  if (!data && loading) return <Loading />;
  if (!data) {
    return (
      <Screen onRefresh={() => void reload()} refreshing={loading}>
        <Banner tone="error">{messageOf(error)}</Banner>
        <Button label="Try again" onPress={() => void reload()} />
      </Screen>
    );
  }

  const current = data.today.slice(0, 7);
  const shown = month ?? current;
  const todayDay = data.calendar.find((day) => day.date === data.today);
  const notCheckedIn = needsCheckIn(todayDay) && !data.todayStatus?.firstIn;
  const lateDays = data.calendar.filter((day) => day.isLate).length;
  const workedMinutes = data.calendar.reduce((sum, day) => sum + (day.workedMinutes ?? 0), 0);
  const go = (href: Href) => router.navigate(href);

  return (
    <Screen onRefresh={() => void reload()} refreshing={loading}>
      <TodayCard
        status={data.todayStatus}
        notCheckedIn={notCheckedIn}
        shift={data.shift}
        timezone={data.timezone}
        onLive={() => go('/')}
      />

      <Card title="Alerts">
        <Alerts data={data} notCheckedIn={notCheckedIn} go={go} unread={notices?.unread ?? 0} />
      </Card>

      <MonthSwitcher month={shown} current={current} onChange={(next) => setMonth(next === current ? null : next)} />
      {error ? <Banner tone="error">{`${messageOf(error)} Showing the last figures that loaded.`}</Banner> : null}

      <Card title="Your calendar">
        <MonthCalendar days={data.calendar} today={data.today} />
        {data.upcomingHolidays.length > 0 ? (
          <View style={styles.nextBox}>
            <Text style={styles.nextTitle}>Next holidays</Text>
            {data.upcomingHolidays.slice(0, 3).map((holiday) => (
              <View key={holiday.date} style={styles.nextRow}>
                <View style={[styles.square, { backgroundColor: colors.holiday }]} />
                <Text style={styles.nextName}>{holiday.name}</Text>
                <Text style={styles.nextDate}>{formatDmy(holiday.date)}</Text>
              </View>
            ))}
          </View>
        ) : null}
      </Card>

      <Text style={styles.section}>All screens</Text>
      <View style={styles.hub}>
        <HubTile
          icon="live"
          title="Live"
          detail={
            data.todayStatus?.liveStatus === 'live'
              ? 'You are checked in'
              : data.todayStatus?.liveStatus === 'checked_out'
                ? 'Day complete'
                : data.shift
                  ? `Shift starts ${formatHhMm(data.shift.start)}`
                  : 'Check in and out'
          }
          onPress={() => go('/')}
        />
        <HubTile
          icon="attendance"
          title="Attendance"
          detail={lateDays > 0 ? `${lateDays} late ${lateDays === 1 ? 'day' : 'days'}` : 'Your days'}
          onPress={() => go('/attendance')}
        />
        <HubTile
          icon="salary"
          title="Payroll"
          detail={data.totals.payable === null ? 'Salary not set yet' : `${formatMoney(data.totals.payable)} so far`}
          onPress={() => go('/payroll')}
        />
        <HubTile
          icon="bell"
          title="Notifications"
          detail={(notices?.unread ?? 0) > 0 ? `${notices?.unread} unread` : 'All read'}
          onPress={() => go('/announcements')}
        />
        <HubTile
          icon="holidays"
          title="Holidays"
          detail={
            data.upcomingHolidays[0]
              ? `${data.upcomingHolidays[0].name}, ${formatDmy(data.upcomingHolidays[0].date)}`
              : 'The year’s holidays'
          }
          onPress={() => go('/holidays')}
        />
        <HubTile
          icon="rules"
          title="Rules"
          detail={data.shift ? `Shift starts ${formatHhMm(data.shift.start)}` : 'Your working rules'}
          onPress={() => go('/rules')}
        />
        <HubTile icon="profile" title="Profile" detail="Your details" onPress={() => go('/profile')} />
        <HubTile icon="leave" title="Leave" detail="Ask for time off" onPress={() => go('/leave')} />
      </View>

      <Card title={`Attendance for ${monthName(shown)}`}>
        <AttendanceRing
          totals={data.totals}
          lateDays={lateDays}
          leaveAllowance={data.shift?.paidLeavePerMonth ?? null}
        />
      </Card>

      <Card title="Hours worked each day">
        <HoursChart days={data.calendar} today={data.today} fullDay={data.shift?.fullDayMinutes ?? 0} total={workedMinutes} />
      </Card>

      <Card title={`Pay for ${monthName(shown)}`}>
        <View style={styles.grid}>
          {(
            [
              ['Payable', formatMoney(data.totals.payable)],
              ['Monthly salary', formatMoney(data.totals.monthlySalary)],
              ['PF', formatMoney(data.totals.pfAmount)],
              ['Allowance', formatMoney(data.totals.allowance)],
            ] as const
          ).map(([label, value]) => (
            <View key={label} style={styles.fact}>
              <Small>{label}</Small>
              <Text style={styles.factValue}>{value}</Text>
            </View>
          ))}
        </View>
        {data.totals.monthlySalary === null ? (
          <Small>
            Your salary has not been set yet, so no payable figure can be shown. That is different from
            earning nothing — ask your employer to set it.
          </Small>
        ) : (
          <Pressable onPress={() => go('/payroll')} hitSlop={8}>
            <Text style={styles.linkText}>See how it is worked out ›</Text>
          </Pressable>
        )}
      </Card>
    </Screen>
  );
}

/** Today missing a check-in, by the server's own reading of the day (employeeDashboard.ts). */
function needsCheckIn(day: Day | undefined): boolean {
  if (!day || day.firstIn || day.isWeekOff || day.holidayName) return false;
  return day.dayStatus === null
    ? day.unrecorded === 'absent' || day.unrecorded === 'upcoming' || !day.unrecorded
    : day.dayStatus === 'absent';
}

function TodayCard({
  status,
  notCheckedIn,
  shift,
  timezone,
  onLive,
}: {
  status: Dashboard['todayStatus'];
  notCheckedIn: boolean;
  shift: Dashboard['shift'];
  timezone: string;
  onLive: () => void;
}) {
  const live = status?.liveStatus === 'live' && status.firstIn !== null;
  const worked =
    live && status?.firstIn
      ? Math.max(status.workedMinutes, Math.floor((Date.now() - Date.parse(status.firstIn)) / 60_000))
      : (status?.workedMinutes ?? 0);
  const full = shift?.fullDayMinutes ?? 0;
  const share = full > 0 ? Math.min(100, Math.round((worked / full) * 100)) : 0;
  const heading = live
    ? 'You are checked in'
    : notCheckedIn
      ? 'Not checked in yet'
      : status
        ? (DAY_STATUS_LABEL[status.dayStatus] ?? status.dayStatus)
        : 'Nothing recorded yet';
  const time = (iso: string | null) => (iso ? formatTime(iso, timezone).toUpperCase() : '—');

  return (
    <Card title="Today">
      <View style={styles.todayHead}>
        <View
          style={[
            styles.dotBig,
            { backgroundColor: live ? colors.present : notCheckedIn ? colors.warn : colors.ink3 },
          ]}
        />
        <Text style={styles.todayHeading}>{heading}</Text>
      </View>
      {shift ? (
        <Small>
          Shift starts {formatHhMm(shift.start)}. A full day is {formatClock(shift.fullDayMinutes)} hours.
        </Small>
      ) : null}
      <View style={styles.facts3}>
        <Fact3 label="Clock in" value={time(status?.firstIn ?? null)} />
        <Fact3 label="Clock out" value={live ? '—' : time(status?.lastOut ?? null)} line />
        <Fact3 label="Time at work" value={formatClock(worked)} line />
      </View>
      {full > 0 ? (
        <View style={styles.progressBox}>
          <View style={styles.progressHead}>
            <Small>Full day</Small>
            <Text style={styles.progressValue}>{share}%</Text>
          </View>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${share}%` }]} />
          </View>
        </View>
      ) : null}
      <Button
        label={notCheckedIn ? 'Go and check in' : live ? 'Go and check out' : 'Open Live'}
        variant={notCheckedIn || live ? 'primary' : 'secondary'}
        onPress={onLive}
      />
    </Card>
  );
}

function Fact3({ label, value, line = false }: { label: string; value: string; line?: boolean }) {
  return (
    <View style={[styles.fact3, line && styles.fact3Line]}>
      <Small>{label}</Small>
      <Text style={styles.fact3Value} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
        {value}
      </Text>
    </View>
  );
}

type Alert = { key: string; level: 'urgent' | 'soon' | 'info'; title: string; detail: string; href: Href };

/** What needs this person, most pressing first (the website's employeeAlerts). */
function Alerts({
  data,
  notCheckedIn,
  unread,
  go,
}: {
  data: Dashboard;
  notCheckedIn: boolean;
  unread: number;
  go: (href: Href) => void;
}) {
  const { notices } = useShellNotices();
  const list: Alert[] = [];
  if (notices?.checkoutAsk) {
    list.push({
      key: 'checkout',
      level: 'urgent',
      title: `What time did you leave on ${formatDmy(notices.checkoutAsk.workDate)}?`,
      detail: 'No check-out was recorded that day. Tell your employer the time.',
      href: '/',
    });
  }
  if (notCheckedIn) {
    list.push({
      key: 'checkin',
      level: 'soon',
      title: 'You have not checked in today',
      detail: 'Check in when you reach work, so today is counted.',
      href: '/',
    });
  }
  if (notices?.announcement) {
    list.push({
      key: 'announcement',
      level: 'urgent',
      title: notices.announcement.title,
      detail: 'An urgent notice from your employer.',
      href: '/announcements',
    });
  }
  const others = unread - (notices?.announcement ? 1 : 0);
  if (others > 0) {
    list.push({
      key: 'unread',
      level: 'soon',
      title: `${others} unread ${others === 1 ? 'notification' : 'notifications'}`,
      detail: 'From your employer.',
      href: '/announcements',
    });
  }
  for (const leave of data.decidedLeave) {
    const approved = leave.status === 'approved';
    list.push({
      key: `decided-${leave.id}`,
      level: approved ? 'info' : 'soon',
      title: approved ? 'Your leave was approved' : 'Your leave was not approved',
      detail: span(leave.fromDate, leave.toDate),
      href: '/leave',
    });
  }
  for (const leave of data.pendingLeave) {
    list.push({
      key: `pending-${leave.id}`,
      level: 'info',
      title: 'Your leave request is waiting',
      detail: `${span(leave.fromDate, leave.toDate)}. Your employer has not decided yet.`,
      href: '/leave',
    });
  }
  const holiday = data.upcomingHolidays[0];
  if (holiday && holiday.daysAway <= 7) {
    const away = holiday.daysAway <= 0 ? 'today' : holiday.daysAway === 1 ? 'tomorrow' : `in ${holiday.daysAway} days`;
    list.push({
      key: 'holiday',
      level: 'info',
      title: `${holiday.name} ${holiday.daysAway <= 1 ? 'is ' : ''}${away}`,
      detail: `Holiday on ${formatDmy(holiday.date)}.`,
      href: '/holidays',
    });
  }
  const order = { urgent: 0, soon: 1, info: 2 };
  list.sort((a, b) => order[a.level] - order[b.level]);

  if (list.length === 0) {
    return (
      <View style={styles.alertRow}>
        <View style={[styles.dotBig, { backgroundColor: colors.present }]} />
        <Text style={styles.alertEmpty}>Nothing new. You are up to date.</Text>
      </View>
    );
  }
  return (
    <View style={{ gap: space.md }}>
      {list.map((alert) => (
        <Pressable key={alert.key} onPress={() => go(alert.href)} style={styles.alertRow}>
          <View
            style={[
              styles.dotBig,
              {
                backgroundColor:
                  alert.level === 'urgent' ? colors.absent : alert.level === 'soon' ? colors.warnSoft : colors.brand,
              },
            ]}
          />
          <View style={{ flex: 1 }}>
            <Text style={styles.alertTitle}>{alert.title}</Text>
            <Small>{alert.detail}</Small>
          </View>
          <Icon name="chevronRight" size={18} color={colors.ink3} />
        </Pressable>
      ))}
    </View>
  );
}

function span(from: string, to: string): string {
  return from === to ? formatDmy(from) : `${formatDmy(from)} to ${formatDmy(to)}`;
}

const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

/** What a calendar cell shows, by the website's rule (PersonalCalendar.tsx `state`). */
function cellState(day: Day, isToday: boolean): string | null {
  if (day.holidayName) return 'holiday';
  const missing = day.dayStatus === 'absent' || (!day.dayStatus && day.unrecorded === 'absent');
  if (isToday && missing && !day.firstIn) return null;
  if (day.dayStatus) return day.dayStatus;
  if (day.unrecorded === 'absent') return 'absent';
  if (day.unrecorded === 'leave') return 'leave';
  if (day.isWeekOff) return 'weekend';
  if (day.unrecorded === 'before_joining') return 'before';
  return null;
}

function MonthCalendar({ days, today }: { days: Day[]; today: string }) {
  if (days.length === 0) return <Small>No days in this period.</Small>;
  const first = days[0]?.date ?? today;
  const lead = new Date(`${first}T00:00:00Z`).getUTCDay();
  const cells: (Day | null)[] = [...Array.from({ length: lead }, () => null), ...days];
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (Day | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

  return (
    <View style={{ gap: space.md }}>
      <Text style={styles.calTitle}>{monthName(first.slice(0, 7)).toUpperCase()}</Text>
      <View style={styles.week}>
        {WEEKDAYS.map((name, index) => (
          <Text
            key={name}
            style={[
              styles.weekday,
              index === 0 && { color: colors.absent },
              index === 6 && { color: colors.brandInk },
            ]}
          >
            {name}
          </Text>
        ))}
      </View>
      {weeks.map((week, w) => (
        <View key={w} style={styles.week}>
          {week.map((day, d) =>
            day ? <Cell key={day.date} day={day} today={today} /> : <View key={`x${d}`} style={styles.cellEmpty} />,
          )}
        </View>
      ))}
      <View style={styles.legend}>
        {LEGEND.map((item) => {
          const tone = dayTone(item.status);
          return (
            <View key={item.status} style={styles.legendItem}>
              <Badge status={item.status} letter={tone.letter} size={20} />
              <Text style={styles.legendText}>{item.label}</Text>
            </View>
          );
        })}
        <View style={styles.legendItem}>
          <Badge status="before" letter="–" size={20} />
          <Text style={styles.legendText}>Before joining</Text>
        </View>
      </View>
    </View>
  );
}

function Cell({ day, today }: { day: Day; today: string }) {
  const isToday = day.date === today;
  const status = cellState(day, isToday);
  const tone = status && status !== 'before' ? dayTone(status) : null;
  const dayNumber = Number(day.date.slice(8));
  return (
    <View
      style={[
        styles.cell,
        tone
          ? {
              backgroundColor: status === 'weekend' ? colors.raised : alpha(tone.wash, 0.25),
              borderColor: alpha(tone.wash, 0.6),
              borderStyle: 'solid',
            }
          : null,
        isToday && styles.cellToday,
      ]}
    >
      <View style={styles.cellTop}>
        <Text style={[styles.cellNumber, isToday && { color: colors.brandInk }]}>{dayNumber}</Text>
        {status ? <Badge status={status} letter={status === 'before' ? '–' : (tone?.letter ?? '')} size={15} /> : null}
      </View>
      {day.isLate ? <Text style={styles.cellLate}>Late</Text> : null}
    </View>
  );
}

function Badge({ status, letter, size }: { status: string; letter: string; size: number }) {
  const solid = status !== 'weekend' && status !== 'before';
  const tone = dayTone(status);
  return (
    <View
      style={[
        styles.badge,
        { width: size, height: size, borderRadius: size / 3 },
        solid ? { backgroundColor: tone.ink } : { backgroundColor: alpha(colors.line, 0.4) },
      ]}
    >
      <Text style={[styles.badgeText, { fontSize: size * 0.62, color: solid ? colors.surface : colors.ink2 }]}>
        {letter}
      </Text>
    </View>
  );
}

function HubTile({ icon, title, detail, onPress }: { icon: IconName; title: string; detail: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.hubTile, pressed && { backgroundColor: colors.brandWash }]}
    >
      <View style={styles.hubHead}>
        <Icon name={icon} size={18} color={colors.ink} />
        <Text style={styles.hubTitle}>{title}</Text>
      </View>
      <Small>{detail}</Small>
    </Pressable>
  );
}

function AttendanceRing({
  totals,
  lateDays,
  leaveAllowance,
}: {
  totals: Dashboard['totals'];
  lateDays: number;
  leaveAllowance: number | null;
}) {
  const parts = [
    { label: 'Present', value: totals.presentDays, color: colors.presentSoft },
    { label: 'Half day', value: totals.halfDays, color: colors.warnSoft },
    { label: 'Leave', value: totals.leaveDays, color: colors.leave },
    { label: 'Absent', value: totals.absentDays, color: colors.absentSoft },
  ];
  const counted = parts.reduce((sum, part) => sum + part.value, 0);
  const attended = totals.presentDays + totals.halfDays;
  const share = counted > 0 ? Math.round((attended / counted) * 100) : 0;
  const size = 150;
  const stroke = 16;
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  let offset = 0;

  return (
    <View style={{ gap: space.lg }}>
      <View style={styles.ringRow}>
        <View style={{ width: size, height: size }}>
          <Svg width={size} height={size}>
            <Circle cx={size / 2} cy={size / 2} r={r} stroke={alpha(colors.line, 0.4)} strokeWidth={stroke} fill="none" />
            {counted > 0
              ? parts.map((part) => {
                  if (part.value === 0) return null;
                  const length = (part.value / counted) * circumference;
                  const circle = (
                    <Circle
                      key={part.label}
                      cx={size / 2}
                      cy={size / 2}
                      r={r}
                      stroke={part.color}
                      strokeWidth={stroke}
                      fill="none"
                      strokeDasharray={`${Math.max(0, length - 2)} ${circumference}`}
                      strokeDashoffset={-offset}
                      rotation={-90}
                      origin={`${size / 2}, ${size / 2}`}
                    />
                  );
                  offset += length;
                  return circle;
                })
              : null}
          </Svg>
          <View style={styles.ringCenter}>
            <Text style={styles.ringShare}>{share}%</Text>
            <Small>
              {attended} of {counted} days
            </Small>
          </View>
        </View>
        <View style={styles.ringLegend}>
          {parts.map((part) => (
            <View key={part.label} style={styles.ringLegendRow}>
              <View style={[styles.square, { backgroundColor: part.color }]} />
              <Text style={styles.ringLegendLabel}>{part.label}</Text>
              <Text style={styles.ringLegendValue}>{part.value}</Text>
            </View>
          ))}
        </View>
      </View>
      <View style={styles.facts2}>
        <View style={styles.fact2}>
          <Small>Late arrivals</Small>
          <Text style={styles.fact3Value}>{lateDays}</Text>
        </View>
        <View style={[styles.fact2, styles.fact3Line]}>
          <Small>Paid leave used</Small>
          <Text style={styles.fact3Value}>
            {totals.paidLeaveDays} of {leaveAllowance ?? 0}
          </Text>
        </View>
      </View>
    </View>
  );
}

function HoursChart({ days, today, fullDay, total }: { days: Day[]; today: string; fullDay: number; total: number }) {
  const points = days
    .filter((day) => {
      if (day.date >= today) return false;
      if ((day.workedMinutes ?? 0) > 0) return true;
      if (day.isWeekOff || day.holidayName) return false;
      return day.dayStatus === 'absent' || day.unrecorded === 'absent';
    })
    .map((day) => ({
      date: day.date,
      minutes: day.workedMinutes ?? 0,
      overtime: Math.min(day.workedMinutes ?? 0, day.overtimeMinutes ?? 0),
    }));
  const worked = points.filter((point) => point.minutes > 0);
  const average = worked.length > 0 ? worked.reduce((s, p) => s + p.minutes, 0) / worked.length : 0;
  const overtime = points.reduce((s, p) => s + p.overtime, 0);
  const top = Math.max(fullDay, ...points.map((point) => point.minutes), 1);
  const HEIGHT = 110;

  return (
    <View style={{ gap: space.lg }}>
      <View style={styles.hoursRow}>
        <View>
          <Small>Total</Small>
          <Text style={styles.hoursValue}>{formatClock(total)}</Text>
        </View>
        <View>
          <Small>Average day</Small>
          <Text style={styles.hoursValue}>{formatClock(average)}</Text>
        </View>
        <View>
          <Small>Overtime</Small>
          <Text style={styles.hoursValue}>{formatClock(overtime)}</Text>
        </View>
      </View>
      {points.length === 0 ? (
        <Small>No finished working days in this period yet.</Small>
      ) : (
        <View style={[styles.chart, { height: HEIGHT }]}>
          {fullDay > 0 ? (
            <View style={[styles.fullLine, { bottom: (fullDay / top) * HEIGHT }]} />
          ) : null}
          {points.map((point) => (
            <View key={point.date} style={styles.barSlot}>
              <View
                style={[
                  styles.bar,
                  {
                    height: Math.max(3, (point.minutes / top) * HEIGHT),
                    backgroundColor: point.minutes === 0 ? colors.absentSoft : colors.brand,
                  },
                ]}
              />
            </View>
          ))}
        </View>
      )}
      {fullDay > 0 ? <Small>The line is a full day: {formatClock(fullDay)} hours.</Small> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  todayHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  todayHeading: { fontFamily: fonts.bodyMedium, fontSize: 24, color: colors.ink, flexShrink: 1 },
  dotBig: { width: 10, height: 10, borderRadius: 5 },
  facts3: {
    flexDirection: 'row',
    borderWidth: 1,
    borderColor: colors.cardLine,
    borderRadius: radius.md,
    overflow: 'hidden',
  },
  fact3: { flex: 1, paddingHorizontal: space.md, paddingVertical: space.sm, gap: 2 },
  fact3Line: { borderLeftWidth: 1, borderLeftColor: colors.cardLine },
  fact3Value: { fontFamily: fonts.bodySemi, fontSize: 19, color: colors.ink },
  progressBox: { gap: 6 },
  progressHead: { flexDirection: 'row', justifyContent: 'space-between' },
  progressValue: { fontFamily: fonts.bodySemi, fontSize: 14, color: colors.ink },
  track: { height: 10, borderRadius: 5, backgroundColor: alpha(colors.line, 0.4), overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 5, backgroundColor: colors.presentSoft },
  alertRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  alertEmpty: { fontFamily: fonts.body, fontSize: 17, color: colors.ink2 },
  alertTitle: { fontFamily: fonts.bodyMedium, fontSize: 16, color: colors.ink },
  calTitle: { fontFamily: fonts.displayBold, fontSize: 30, color: colors.brandInk },
  week: { flexDirection: 'row', gap: 4 },
  weekday: {
    flex: 1,
    textAlign: 'center',
    fontFamily: fonts.displaySemi,
    fontSize: 13,
    color: colors.ink2,
  },
  cell: {
    flex: 1,
    aspectRatio: 0.78,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.line,
    backgroundColor: colors.surface,
    padding: 3,
    justifyContent: 'space-between',
  },
  cellEmpty: { flex: 1, aspectRatio: 0.78 },
  cellToday: { borderWidth: 2, borderStyle: 'solid', borderColor: colors.brand },
  cellTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  cellNumber: { fontFamily: fonts.bodySemi, fontSize: 12, color: colors.ink },
  cellLate: { fontFamily: fonts.body, fontSize: 9, color: colors.warn },
  badge: { alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontFamily: fonts.bodyBold },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendText: { fontFamily: fonts.body, fontSize: 14, color: colors.ink2 },
  nextBox: {
    backgroundColor: colors.raised,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.cardLine,
    padding: space.lg,
    gap: space.md,
  },
  nextTitle: { fontFamily: fonts.bodyMedium, fontSize: 15, color: colors.ink },
  nextRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  nextName: { flex: 1, fontFamily: fonts.body, fontSize: 15, color: colors.ink },
  nextDate: { fontFamily: fonts.body, fontSize: 14, color: colors.ink3 },
  square: { width: 10, height: 10, borderRadius: 2 },
  section: {
    fontFamily: fonts.displaySemi,
    fontSize: 18,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: colors.brandInk,
    marginBottom: -space.sm,
  },
  hub: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
  hubTile: {
    width: '48%',
    flexGrow: 1,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.cardLine,
    borderRadius: radius.md,
    padding: space.md,
    gap: 4,
  },
  hubHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  hubTitle: { fontFamily: fonts.bodySemi, fontSize: 17, color: colors.ink },
  ringRow: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  ringCenter: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  ringShare: { fontFamily: fonts.bodySemi, fontSize: 30, color: colors.ink },
  ringLegend: { flex: 1, gap: space.sm },
  ringLegendRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  ringLegendLabel: { flex: 1, fontFamily: fonts.body, fontSize: 15, color: colors.ink2 },
  ringLegendValue: { fontFamily: fonts.bodySemi, fontSize: 15, color: colors.ink },
  facts2: {
    flexDirection: 'row',
    borderWidth: 1,
    borderColor: colors.cardLine,
    borderRadius: radius.md,
    overflow: 'hidden',
  },
  fact2: { flex: 1, paddingHorizontal: space.md, paddingVertical: space.sm, gap: 2 },
  hoursRow: { flexDirection: 'row', justifyContent: 'space-between' },
  hoursValue: { fontFamily: fonts.bodySemi, fontSize: 26, color: colors.ink },
  chart: { flexDirection: 'row', alignItems: 'flex-end', gap: 2 },
  fullLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    borderTopWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.ink3,
  },
  barSlot: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
  bar: { width: '80%', maxWidth: 14, borderTopLeftRadius: 3, borderTopRightRadius: 3 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 1, backgroundColor: colors.cardLine, borderRadius: radius.md, overflow: 'hidden', borderWidth: 1, borderColor: colors.cardLine },
  fact: { width: '49.8%', flexGrow: 1, backgroundColor: colors.surface, padding: space.md, gap: 2 },
  factValue: { fontFamily: fonts.bodySemi, fontSize: 22, color: colors.ink },
  linkText: { fontFamily: fonts.bodySemi, fontSize: 15, color: colors.brandInk },
});
