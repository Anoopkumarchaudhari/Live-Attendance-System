import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { messageOf } from '../../src/api/errors';
import { useApiData } from '../../src/api/useApiData';
import type { AttendanceResponse, AttendanceRow } from '../../src/punch/today';
import { useUser } from '../../src/session/SessionContext';
import { Banner, Body, Loading, MonthSwitcher, Screen, Small, StatusChip } from '../../src/ui/components';
import { DAY_STATUS_LABEL, formatMinutes, formatTime } from '../../src/ui/format';
import { dayTone } from '../../src/ui/status';
import { colors, fonts, radius, space } from '../../src/ui/theme';

/**
 * A month of days, newest first: the same rows as the website's Attendance page, in
 * the same words ("12:07 PM – 08:13 PM · 8h 05m", "Today · still in").
 */
export default function Attendance() {
  const user = useUser();
  const [month, setMonth] = useState<string | null>(null);
  const { data, error, loading, reload } = useApiData<AttendanceResponse>(
    month ? `/me/attendance?from=${month}-01` : '/me/attendance',
  );

  if (!data && loading) return <Loading />;

  const current = data?.today.slice(0, 7) ?? '';
  const shown = month ?? current;
  const rows = data?.rows ?? [];

  return (
    <Screen onRefresh={() => void reload()} refreshing={loading}>
      {data ? <MonthSwitcher month={shown} current={current} onChange={(next) => setMonth(next === current ? null : next)} /> : null}
      {error ? <Banner tone="error">{messageOf(error)}</Banner> : null}
      {data ? (
        <Small>
          {rows.length === 0 ? 'No days recorded in this month.' : `${rows.length} ${rows.length === 1 ? 'day' : 'days'} recorded`}
        </Small>
      ) : null}
      {rows.length > 0 ? (
        <View style={styles.list}>
          {rows.map((row, index) => (
            <Day
              key={row.id}
              row={row}
              today={data?.today ?? ''}
              timezone={user.timezone}
              last={index === rows.length - 1}
            />
          ))}
        </View>
      ) : null}
    </Screen>
  );
}

function Day({ row, today, timezone, last }: { row: AttendanceRow; today: string; timezone: string; last: boolean }) {
  const status = row.dayStatus;
  const tone = status ? dayTone(status) : null;
  const time = (iso: string) => formatTime(iso, timezone).toUpperCase();
  const isToday = row.workDate === today;

  return (
    <View style={[styles.row, !last && styles.rowLine]}>
      <View style={styles.top}>
        <Text style={styles.date}>{dateLabel(row.workDate)}</Text>
        {status && tone ? (
          <StatusChip letter={tone.letter} label={DAY_STATUS_LABEL[status] ?? status} ink={tone.ink} wash={tone.wash} />
        ) : null}
      </View>
      <Text style={styles.times}>
        {isToday ? 'Today · ' : ''}
        {row.firstIn ? time(row.firstIn) : 'No check-in'}
        {row.isLate && row.lateByMinutes ? <Text style={styles.late}> +{row.lateByMinutes}m</Text> : null}
        {row.lastOut ? ` – ${time(row.lastOut)}` : row.firstIn ? (isToday ? ' – still in' : ' – no check-out') : ''}
        {row.lastOut && row.workedMinutes > 0 ? ` · ${formatMinutes(row.workedMinutes)}` : ''}
      </Text>
      {row.lateReason ? (
        <Body muted>
          You said: <Text style={styles.quote}>“{row.lateReason.text}”</Text>
        </Body>
      ) : null}
    </View>
  );
}

/** '2026-12-22' → 'Tue 22-12-2026', as the website lists days. */
function dateLabel(workDate: string): string {
  const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' }).format(
    new Date(`${workDate}T00:00:00Z`),
  );
  const [y, m, d] = workDate.split('-');
  return `${weekday} ${d}-${m}-${y}`;
}

const styles = StyleSheet.create({
  list: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.cardLine,
    overflow: 'hidden',
  },
  row: { paddingHorizontal: 20, paddingVertical: space.lg, gap: 6 },
  rowLine: { borderBottomWidth: 1, borderBottomColor: colors.cardLine },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.md },
  date: { fontFamily: fonts.bodyMedium, fontSize: 18, color: colors.ink },
  times: { fontFamily: fonts.body, fontSize: 16, color: colors.ink2 },
  late: { fontFamily: fonts.bodyMedium, color: colors.warn },
  quote: { fontStyle: 'italic' },
});
