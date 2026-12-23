import { StyleSheet, Text, View } from 'react-native';
import { Small } from './components';
import { dayTone, LEGEND } from './status';
import { alpha, colors, fonts } from './theme';

/** A day of GET /me/dashboard's `calendar`. */
export interface CalendarDay {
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

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** What a calendar cell shows, by the website's rule (PersonalCalendar.tsx `state`). */
function cellState(day: CalendarDay, isToday: boolean): string | null {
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

/** The month as the website's personal calendar draws it: a letter per day, Late marked. */
export function MonthCalendar({ days, today }: { days: CalendarDay[]; today: string }) {
  if (days.length === 0) return <Small>No days in this period.</Small>;
  const first = days[0]?.date ?? today;
  const lead = new Date(`${first}T00:00:00Z`).getUTCDay();
  const cells: (CalendarDay | null)[] = [...Array.from({ length: lead }, () => null), ...days];
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: (CalendarDay | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

  return (
    <View style={styles.box}>
      <View style={styles.week}>
        {WEEKDAYS.map((name) => (
          <Text key={name} style={styles.weekday}>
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
        {LEGEND.map((item) => (
          <View key={item.status} style={styles.legendItem}>
            <Badge status={item.status} letter={dayTone(item.status).letter} />
            <Text style={styles.legendText}>{item.label}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function Cell({ day, today }: { day: CalendarDay; today: string }) {
  const isToday = day.date === today;
  const status = cellState(day, isToday);
  const tone = status && status !== 'before' ? dayTone(status) : null;
  return (
    <View
      style={[
        styles.cell,
        status === 'before' && styles.cellBefore,
        tone ? { backgroundColor: alpha(tone.wash, 0.22), borderColor: 'transparent' } : null,
        isToday && styles.cellToday,
      ]}
    >
      <View style={styles.cellTop}>
        <Text style={styles.cellNumber}>{Number(day.date.slice(8))}</Text>
        {tone ? <Badge status={status ?? ''} letter={tone.letter} /> : null}
      </View>
      {day.isLate ? <Text style={styles.cellLate}>Late</Text> : null}
    </View>
  );
}

function Badge({ status, letter }: { status: string; letter: string }) {
  return (
    <View style={[styles.badge, { backgroundColor: dayTone(status).ink }]}>
      <Text style={styles.badgeText}>{letter}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 4 },
  week: { flexDirection: 'row', gap: 4 },
  weekday: { flex: 1, textAlign: 'center', fontFamily: fonts.bodySemi, fontSize: 12, color: colors.ink2 },
  cell: {
    flex: 1,
    height: 48,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.surface,
    padding: 3,
    gap: 2,
  },
  cellBefore: { borderStyle: 'dashed', borderColor: colors.line, backgroundColor: 'transparent' },
  cellEmpty: { flex: 1, height: 48 },
  // Two-pixel edge, one less padding: the cell keeps its size (VIS-021).
  cellToday: { borderWidth: 2, padding: 2, borderStyle: 'solid', borderColor: colors.checkin },
  cellTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cellNumber: { fontFamily: fonts.bodySemi, fontSize: 13, color: colors.ink },
  cellLate: { fontFamily: fonts.bodySemi, fontSize: 12, lineHeight: 14, color: colors.half },
  badge: { width: 16, height: 16, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontFamily: fonts.bodyBold, fontSize: 12, lineHeight: 14, color: colors.onFill },
  legend: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    rowGap: 6,
    paddingTop: 8,
    marginTop: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.cardLine,
  },
  legendItem: { width: '33.3%', flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendText: { fontFamily: fonts.body, fontSize: 13, color: colors.ink2 },
});
