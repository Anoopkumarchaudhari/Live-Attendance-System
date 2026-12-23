import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, fonts, radius, space } from './theme';

/**
 * A month to tap dates on: the first tap is the first day, the second the last. Tapping
 * again starts over. Built here rather than taken from a date-picker package: it is
 * small, it looks the same on every phone, and there is no keyboard and no format to get
 * wrong.
 *
 * Dates are calendar dates ('YYYY-MM-DD'), worked out in UTC so no zone can shift one.
 */
export function RangeCalendar({
  from,
  to,
  today,
  marked = new Set<string>(),
  onChange,
}: {
  from: string | null;
  to: string | null;
  today: string;
  /** Days to point out, such as holidays. */
  marked?: ReadonlySet<string>;
  onChange: (from: string | null, to: string | null) => void;
}) {
  const [month, setMonth] = useState(() => (from ?? today).slice(0, 7));

  function tap(day: string) {
    if (!from || to) onChange(day, null);
    else if (day < from) onChange(day, null);
    else onChange(from, day);
  }

  const cells = monthCells(month);
  return (
    <View style={styles.wrap}>
      <View style={styles.head}>
        <Nav label="‹" onPress={() => setMonth(shiftMonth(month, -1))} />
        <Text style={styles.month}>{monthName(month)}</Text>
        <Nav label="›" onPress={() => setMonth(shiftMonth(month, 1))} />
      </View>
      <View style={styles.week}>
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((letter, index) => (
          <Text key={index} style={styles.weekday}>
            {letter}
          </Text>
        ))}
      </View>
      <View style={styles.grid}>
        {cells.map((day, index) => {
          if (!day) return <View key={`blank-${index}`} style={styles.cell} />;
          const end = to ?? from;
          const chosen = from !== null && end !== null && day >= from && day <= end;
          const edge = day === from || day === to;
          return (
            <Pressable
              key={day}
              accessibilityRole="button"
              accessibilityState={{ selected: chosen }}
              accessibilityLabel={day}
              onPress={() => tap(day)}
              style={[styles.cell, chosen && styles.chosen, edge && styles.edge]}
            >
              <Text
                style={[
                  styles.day,
                  marked.has(day) && styles.marked,
                  day === today && styles.today,
                  edge && styles.edgeText,
                ]}
              >
                {Number(day.slice(8))}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function Nav({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.nav} hitSlop={8}>
      <Text style={styles.navText}>{label}</Text>
    </Pressable>
  );
}

/** 'YYYY-MM' → the month's days, with blanks before the first so Monday is column one. */
function monthCells(month: string): (string | null)[] {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 1, 1));
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7;
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let d = 1; d <= days; d++) cells.push(`${month}-${String(d).padStart(2, '0')}`);
  return cells;
}

function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const next = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}`;
}

function monthName(month: string): string {
  return new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${month}-01T00:00:00Z`),
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space.sm },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  month: { fontSize: 17, fontFamily: fonts.bodyBold, color: colors.ink },
  nav: { paddingHorizontal: space.md, paddingVertical: space.xs },
  navText: { fontFamily: fonts.body, fontSize: 26, color: colors.brandInk },
  week: { flexDirection: 'row' },
  weekday: { width: `${100 / 7}%`, textAlign: 'center', color: colors.ink3, fontFamily: fonts.bodySemi },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: {
    width: `${100 / 7}%`,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chosen: { backgroundColor: colors.brandWash },
  edge: { backgroundColor: colors.brand, borderRadius: radius.md },
  day: { fontFamily: fonts.body, fontSize: 16, color: colors.ink },
  marked: { color: colors.absent, fontFamily: fonts.bodyBold },
  today: { textDecorationLine: 'underline', fontFamily: fonts.bodyBold },
  edgeText: { color: colors.onBrand },
});
