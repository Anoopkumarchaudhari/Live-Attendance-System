import { StyleSheet, Text, View } from 'react-native';
import type { AttendanceRow } from '../punch/today';
import { DAY_STATUS_LABEL, formatMinutes, formatTime } from './format';
import { dayTone } from './status';
import { alpha, colors, fonts } from './theme';

/** One day of attendance: date, times, and its status pill. On Attendance and Live. */
export function DayRow({ row, today, timezone, last }: { row: AttendanceRow; today: string; timezone: string; last: boolean }) {
  const status = row.dayStatus;
  const tone = status ? dayTone(status) : null;
  const time = (iso: string) => formatTime(iso, timezone).toUpperCase();
  const isToday = row.workDate === today;
  // Checked in and not out yet: the day is still running, so not "Present" yet.
  const live = isToday && !!row.firstIn && !row.lastOut;
  const date = new Date(`${row.workDate}T00:00:00Z`);
  const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' }).format(date);
  const times = row.firstIn
    ? `${time(row.firstIn)} – ${row.lastOut ? time(row.lastOut) : isToday ? 'in' : 'no check-out'}`
    : 'No check-in';
  const sub = [
    isToday ? 'Today' : null,
    row.lastOut && row.workedMinutes > 0 ? formatMinutes(row.workedMinutes) : null,
    row.isLate ? (row.lateByMinutes ? `Late ${row.lateByMinutes}m` : 'Late') : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <View style={[styles.row, !last && styles.rowLine]}>
      <View style={styles.date}>
        <Text style={styles.dateNumber}>{Number(row.workDate.slice(8))}</Text>
        <Text style={styles.dateDay}>{weekday}</Text>
      </View>
      <View style={styles.middle}>
        <Text style={styles.times} numberOfLines={1}>
          {times}
        </Text>
        {sub ? <Text style={styles.sub}>{sub}</Text> : null}
        {row.lateReason ? (
          <Text style={styles.sub} numberOfLines={2}>
            “{row.lateReason.text}”
          </Text>
        ) : null}
      </View>
      {live ? (
        <View style={[styles.pill, { backgroundColor: alpha(colors.presentSoft, 0.2) }]}>
          <View style={styles.liveDot} />
          <Text style={[styles.pillText, { color: colors.present }]}>Live</Text>
        </View>
      ) : status && tone ? (
        <View style={[styles.pill, { backgroundColor: alpha(tone.wash, 0.2) }]}>
          <View style={[styles.letter, { backgroundColor: tone.ink }]}>
            <Text style={styles.letterText}>{tone.letter}</Text>
          </View>
          <Text style={[styles.pillText, { color: tone.ink }]}>{DAY_STATUS_LABEL[status] ?? status}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingLeft: 14, paddingRight: 12 },
  rowLine: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.cardLine },
  date: { width: 34, alignItems: 'center' },
  dateNumber: { fontFamily: fonts.bodyBold, fontSize: 20, lineHeight: 24, color: colors.ink },
  dateDay: { fontFamily: fonts.body, fontSize: 12, lineHeight: 16, color: colors.ink2 },
  middle: { flex: 1, minWidth: 0 },
  times: { fontFamily: fonts.bodyMedium, fontSize: 16, lineHeight: 21, color: colors.ink },
  sub: { fontFamily: fonts.body, fontSize: 13, lineHeight: 18, color: colors.ink2 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 26, paddingLeft: 4, paddingRight: 9, borderRadius: 13 },
  letter: { width: 18, height: 18, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  letterText: { fontFamily: fonts.bodyBold, fontSize: 12, lineHeight: 14, color: colors.onFill },
  pillText: { fontFamily: fonts.bodySemi, fontSize: 13 },
  liveDot: { width: 8, height: 8, marginLeft: 5, borderRadius: 4, backgroundColor: colors.present },
});
