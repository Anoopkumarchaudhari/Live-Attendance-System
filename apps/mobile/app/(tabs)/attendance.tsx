import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { messageOf } from '../../src/api/errors';
import { useApiData } from '../../src/api/useApiData';
import type { AttendanceResponse } from '../../src/punch/today';
import { useUser } from '../../src/session/SessionContext';
import { Banner, Loading, MonthSwitcher, Screen, Segmented, Small } from '../../src/ui/components';
import { DayRow } from '../../src/ui/DayRow';
import { localDateOf } from '../../src/ui/format';
import { MonthCalendar, type CalendarDay } from '../../src/ui/MonthCalendar';
import { colors } from '../../src/ui/theme';

const VIEWS = [
  { key: 'list', label: 'List' },
  { key: 'calendar', label: 'Calendar' },
] as const;

/** A month of days, newest first, or the same month as a calendar. */
export default function Attendance() {
  const user = useUser();
  const [view, setView] = useState<'list' | 'calendar'>('list');
  const [month, setMonth] = useState<string | null>(null);
  const { data, error, loading, reload } = useApiData<AttendanceResponse>(
    month ? `/me/attendance?from=${month}-01` : '/me/attendance',
    { keep: true },
  );

  if (!data && loading && month === null) return <Loading />;

  const current = (data?.today ?? localDateOf(new Date().toISOString(), user.timezone)).slice(0, 7);
  const shown = month ?? current;
  const rows = data?.rows ?? [];

  return (
    <Screen onRefresh={() => void reload()} refreshing={loading}>
      <MonthSwitcher month={shown} current={current} onChange={(next) => setMonth(next === current ? null : next)} />
      <Segmented options={VIEWS} value={view} onChange={setView} />
      {error ? <Banner tone="error">{messageOf(error)}</Banner> : null}
      {view === 'calendar' && data ? (
        <Calendar month={shown} />
      ) : data && rows.length === 0 ? (
        <Small>No days recorded.</Small>
      ) : rows.length > 0 ? (
        <View style={styles.list}>
          {rows.map((row, index) => (
            <DayRow key={row.id} row={row} today={data?.today ?? ''} timezone={user.timezone} last={index === rows.length - 1} />
          ))}
        </View>
      ) : null}
    </Screen>
  );
}

/** The month's calendar, from the dashboard's reading of each day. */
function Calendar({ month }: { month: string }) {
  const { data, error, loading } = useApiData<{ today: string; calendar: CalendarDay[] }>(
    `/me/dashboard?period=${month}`,
    { keep: true },
  );
  if (!data) return loading ? <Small>…</Small> : <Banner tone="error">{messageOf(error)}</Banner>;
  return (
    <View style={styles.card}>
      <MonthCalendar days={data.calendar} today={data.today} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.cardLine,
    padding: 12,
  },
  list: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.cardLine,
    overflow: 'hidden',
  },
});
