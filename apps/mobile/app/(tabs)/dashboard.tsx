import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { useRouter, type Href } from 'expo-router';
import { messageOf } from '../../src/api/errors';
import { useApiData } from '../../src/api/useApiData';
import { Banner, Button, Group, ListRow, Loading, Screen, Section, Small, monthName } from '../../src/ui/components';
import { formatClock, formatLongDate, formatTime, formatWorkDate, DAY_STATUS_LABEL } from '../../src/ui/format';
import { useShellNotices } from '../../src/ui/shell';
import { Icon } from '../../src/ui/icons';
import type { CalendarDay } from '../../src/ui/MonthCalendar';
import { alpha, colors, fonts, space } from '../../src/ui/theme';

/** GET /me/dashboard (employee.routes.ts): the parts the summary shows. */
interface Dashboard {
  today: string;
  timezone: string;
  todayStatus: {
    dayStatus: string;
    liveStatus: string;
    firstIn: string | null;
    lastOut: string | null;
    workedMinutes: number;
  } | null;
  pendingLeave: { id: string; fromDate: string; toDate: string }[];
  decidedLeave: { id: string; fromDate: string; toDate: string; status: string }[];
  upcomingHolidays: { date: string; name: string; daysAway: number }[];
  shift: { start: string; fullDayMinutes: number; paidLeavePerMonth: number } | null;
  totals: {
    presentDays: number;
    halfDays: number;
    absentDays: number;
    leaveDays: number;
    paidLeaveDays: number;
  };
  calendar: CalendarDay[];
}

type Day = CalendarDay;

/**
 * A summary of the month: today (one tap to Live), the days, the hours, the next holiday.
 * Punching stays on Live and the calendar on Attendance, so nothing here is said twice.
 */
export default function DashboardScreen() {
  const router = useRouter();
  const { data, error, loading, reload } = useApiData<Dashboard>('/me/dashboard', { keep: true });

  if (!data && loading) return <Loading />;
  if (!data) {
    return (
      <Screen onRefresh={() => void reload()} refreshing={loading}>
        <Banner tone="error">{messageOf(error)}</Banner>
        <Button label="Try again" onPress={() => void reload()} />
      </Screen>
    );
  }

  const lateDays = data.calendar.filter((day) => day.isLate).length;
  const workedMinutes = data.calendar.reduce((sum, day) => sum + (day.workedMinutes ?? 0), 0);
  const todayDay = data.calendar.find((day) => day.date === data.today);
  const holidays = data.upcomingHolidays.slice(0, 3);

  return (
    <Screen onRefresh={() => void reload()} refreshing={loading}>
      {error ? <Banner tone="error">{messageOf(error)}</Banner> : null}
      <Text style={styles.dateLine}>{formatLongDate(data.today)}</Text>
      <TodayRow status={data.todayStatus} day={todayDay} timezone={data.timezone} onPress={() => router.navigate('/')} />

      <Alerts data={data} notCheckedIn={needsCheckIn(todayDay) && !data.todayStatus?.firstIn} go={(href) => router.navigate(href)} />

      <Section>{monthName(data.today.slice(0, 7))}</Section>
      <View style={styles.card}>
        <AttendanceRing
          totals={data.totals}
          lateDays={lateDays}
          leaveAllowance={data.shift?.paidLeavePerMonth ?? null}
        />
      </View>

      <Section>Hours</Section>
      <View style={styles.card}>
        <HoursChart days={data.calendar} today={data.today} fullDay={data.shift?.fullDayMinutes ?? 0} total={workedMinutes} />
      </View>

      {holidays.length > 0 ? (
        <>
          <Section>Next holidays</Section>
          <Group>
            {holidays.map((holiday, index) => (
              <ListRow key={holiday.date} label={holiday.name} value={formatWorkDate(holiday.date)} last={index === holidays.length - 1} />
            ))}
          </Group>
        </>
      ) : null}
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

/** Today in one line; the tap goes to Live, where the punching is. */
function TodayRow({
  status,
  day,
  timezone,
  onPress,
}: {
  status: Dashboard['todayStatus'];
  day: Day | undefined;
  timezone: string;
  onPress: () => void;
}) {
  const live = status?.liveStatus === 'live' && status.firstIn !== null;
  const worked =
    live && status?.firstIn
      ? Math.max(status.workedMinutes, Math.floor((Date.now() - Date.parse(status.firstIn)) / 60_000))
      : (status?.workedMinutes ?? 0);
  const time = (iso: string | null) => (iso ? formatTime(iso, timezone).toUpperCase() : '');
  const missing = needsCheckIn(day) && !status?.firstIn;
  const heading = live
    ? 'Checked in'
    : status?.firstIn
      ? (DAY_STATUS_LABEL[status.dayStatus] ?? status.dayStatus)
      : day?.holidayName
        ? `Holiday · ${day.holidayName}`
        : day?.isWeekOff
          ? 'Week off'
          : day?.unrecorded === 'leave' || status?.dayStatus === 'leave'
            ? 'On leave'
            : missing
              ? 'Not checked in'
              : 'Nothing recorded';
  const detail = status?.firstIn
    ? `${time(status.firstIn)}${!live && status.lastOut ? ` – ${time(status.lastOut)}` : ''} · ${formatClock(worked)}`
    : null;
  const dot = live ? colors.present : missing ? colors.warnSoft : colors.ink3;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Today: ${heading}. Open Live`}
      onPress={onPress}
      style={({ pressed }) => [styles.card, styles.today, pressed && { backgroundColor: colors.hairline }]}
    >
      <View style={[styles.dot, { backgroundColor: dot }]} />
      <View style={{ flex: 1 }}>
        <Text style={styles.todayTitle}>{heading}</Text>
        {detail ? <Text style={styles.todayDetail}>{detail}</Text> : null}
      </View>
      <Text style={styles.todayLink}>Live</Text>
      <Icon name="chevronRight" size={16} color={colors.ink2} />
    </Pressable>
  );
}

type Alert = { key: string; level: 'urgent' | 'soon' | 'info'; title: string; href: Href };

/** What needs this person, most pressing first (the website's employeeAlerts). */
function Alerts({ data, notCheckedIn, go }: { data: Dashboard; notCheckedIn: boolean; go: (href: Href) => void }) {
  const { notices } = useShellNotices();
  const list: Alert[] = [];
  if (notices?.checkoutAsk) {
    list.push({ key: 'checkout', level: 'urgent', title: `No check-out on ${formatWorkDate(notices.checkoutAsk.workDate)}`, href: '/' });
  }
  if (notices?.announcement) {
    list.push({ key: 'announcement', level: 'urgent', title: notices.announcement.title, href: '/announcements' });
  }
  if (notCheckedIn) list.push({ key: 'checkin', level: 'soon', title: 'Not checked in today', href: '/' });
  const others = (notices?.unread ?? 0) - (notices?.announcement ? 1 : 0);
  if (others > 0) {
    list.push({ key: 'unread', level: 'soon', title: `${others} unread ${others === 1 ? 'notification' : 'notifications'}`, href: '/announcements' });
  }
  for (const leave of data.decidedLeave) {
    const approved = leave.status === 'approved';
    list.push({
      key: `decided-${leave.id}`,
      level: approved ? 'info' : 'soon',
      title: `Leave ${approved ? 'approved' : 'not approved'} · ${span(leave.fromDate, leave.toDate)}`,
      href: '/leave',
    });
  }
  for (const leave of data.pendingLeave) {
    list.push({ key: `pending-${leave.id}`, level: 'info', title: `Leave waiting · ${span(leave.fromDate, leave.toDate)}`, href: '/leave' });
  }
  const order = { urgent: 0, soon: 1, info: 2 };
  list.sort((a, b) => order[a.level] - order[b.level]);
  if (list.length === 0) return null;

  return (
    <>
      <Section>Alerts</Section>
      <Group>
        {list.map((alert, index) => (
          <Pressable
            key={alert.key}
            accessibilityRole="button"
            onPress={() => go(alert.href)}
            style={({ pressed }) => [styles.alert, index > 0 && styles.alertLine, pressed && { backgroundColor: colors.hairline }]}
          >
            <View
              style={[
                styles.dot,
                { backgroundColor: alert.level === 'urgent' ? colors.absent : alert.level === 'soon' ? colors.warnSoft : colors.brand },
              ]}
            />
            <Text style={styles.alertTitle}>{alert.title}</Text>
            <Icon name="chevronRight" size={16} color={colors.ink2} />
          </Pressable>
        ))}
      </Group>
    </>
  );
}

function span(from: string, to: string): string {
  return from === to ? formatWorkDate(from) : `${formatWorkDate(from)} – ${formatWorkDate(to)}`;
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
  // The server's presentDays already counts each half day (payroll.service.ts), so the
  // full days are the difference, and the days attended are presentDays (VIS-002).
  const parts = [
    { label: 'Present', value: Math.max(0, totals.presentDays - totals.halfDays), color: colors.present },
    { label: 'Half day', value: totals.halfDays, color: colors.halfSoft },
    { label: 'Leave', value: totals.leaveDays, color: colors.leave },
    { label: 'Absent', value: totals.absentDays, color: colors.absentSoft },
  ];
  const counted = parts.reduce((sum, part) => sum + part.value, 0);
  const attended = totals.presentDays;
  const share = counted > 0 ? Math.round((attended / counted) * 100) : 0;
  const size = 112;
  const stroke = 12;
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  let offset = 0;

  return (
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
          <View style={styles.rule} />
          <View style={styles.ringLegendRow}>
            <Text style={styles.ringLegendLabel}>Late arrivals</Text>
            <Text style={styles.ringLegendValue}>{lateDays}</Text>
          </View>
          <View style={styles.ringLegendRow}>
            <Text style={styles.ringLegendLabel}>Paid leave used</Text>
            <Text style={styles.ringLegendValue}>
              {totals.paidLeaveDays}
              {leaveAllowance ? ` of ${leaveAllowance}` : ''}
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
  const HEIGHT = 80;

  return (
    <View style={{ gap: 10 }}>
      <View style={styles.hoursRow}>
        <View>
          <Small>Total</Small>
          <Text style={styles.hoursValue}>{formatClock(total)}</Text>
        </View>
        <View>
          <Small>Average</Small>
          <Text style={styles.hoursValue}>{formatClock(average)}</Text>
        </View>
        <View>
          <Small>Overtime</Small>
          <Text style={styles.hoursValue}>{formatClock(overtime)}</Text>
        </View>
      </View>
      {points.length === 0 ? (
        <Small>—</Small>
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
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.cardLine,
    padding: 14,
  },
  today: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingVertical: 8, paddingRight: 12 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  todayTitle: { fontFamily: fonts.bodySemi, fontSize: 15, lineHeight: 20, color: colors.ink },
  todayDetail: { fontFamily: fonts.body, fontSize: 13, lineHeight: 18, color: colors.ink2 },
  todayLink: { fontFamily: fonts.bodySemi, fontSize: 14, color: colors.brandInk },
  dateLine: { fontFamily: fonts.bodySemi, fontSize: 14, color: colors.ink2, marginHorizontal: 4, marginBottom: -4 },
  alert: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 14, paddingVertical: 8 },
  alertLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.cardLine },
  alertTitle: { flex: 1, fontFamily: fonts.body, fontSize: 15, color: colors.ink },
  square: { width: 10, height: 10, borderRadius: 3 },
  rule: { height: StyleSheet.hairlineWidth, backgroundColor: colors.cardLine, marginVertical: 4 },
  ringRow: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  ringCenter: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  ringShare: { fontFamily: fonts.bodyBold, fontSize: 22, color: colors.ink },
  ringLegend: { flex: 1 },
  ringLegendRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 22 },
  ringLegendLabel: { flex: 1, fontFamily: fonts.body, fontSize: 14, color: colors.ink },
  ringLegendValue: { fontFamily: fonts.bodySemi, fontSize: 14, color: colors.ink },
  hoursRow: { flexDirection: 'row', justifyContent: 'space-between' },
  hoursValue: { fontFamily: fonts.bodyBold, fontSize: 20, color: colors.ink },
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
});
