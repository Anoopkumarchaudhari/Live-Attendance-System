import { StyleSheet, Text, View } from 'react-native';
import { messageOf } from '../../src/api/errors';
import { useApiData } from '../../src/api/useApiData';
import type { AttendanceResponse, AttendanceRow } from '../../src/punch/today';
import { useUser } from '../../src/session/SessionContext';
import { Banner, Body, Card, Loading, Screen, Title } from '../../src/ui/components';
import { DAY_STATUS_LABEL, formatMinutes, formatTime, formatWorkDate } from '../../src/ui/format';
import { colors, space } from '../../src/ui/theme';

/** This month, newest first: the same rows as the website's attendance page. */
export default function History() {
  const user = useUser();
  const { data, error, loading, reload } = useApiData<AttendanceResponse>('/me/attendance');

  if (!data && loading) return <Loading />;

  return (
    <Screen onRefresh={() => void reload()} refreshing={loading}>
      <Title>This month</Title>
      {error ? <Banner tone="error">{messageOf(error)}</Banner> : null}
      {data && data.rows.length === 0 ? <Body muted>No days recorded yet this month.</Body> : null}
      {data?.rows.map((row) => <Day key={row.id} row={row} timezone={user.timezone} />)}
    </Screen>
  );
}

function Day({ row, timezone }: { row: AttendanceRow; timezone: string }) {
  const status = row.dayStatus ? (DAY_STATUS_LABEL[row.dayStatus] ?? row.dayStatus) : null;
  const tone =
    row.dayStatus === 'present'
      ? colors.present
      : row.dayStatus === 'absent'
        ? colors.absent
        : row.dayStatus === 'half_day'
          ? colors.half
          : colors.ink2;
  return (
    <Card>
      <View style={styles.top}>
        <Text style={styles.date}>{formatWorkDate(row.workDate)}</Text>
        {status ? <Text style={[styles.status, { color: tone }]}>{status}</Text> : null}
      </View>
      <Body muted>
        {row.firstIn ? `In ${formatTime(row.firstIn, timezone)}` : 'No check-in'}
        {row.lastOut ? ` · Out ${formatTime(row.lastOut, timezone)}` : row.firstIn ? ' · Not checked out' : ''}
        {row.workedMinutes > 0 ? ` · ${formatMinutes(row.workedMinutes)}` : ''}
      </Body>
      {row.isLate && row.lateByMinutes ? (
        <Text style={[styles.late]}>Late by {formatMinutes(row.lateByMinutes)}</Text>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.md },
  date: { fontSize: 17, fontWeight: '700', color: colors.ink },
  status: { fontSize: 15, fontWeight: '700' },
  late: { fontSize: 15, color: colors.warn, fontWeight: '600' },
});
