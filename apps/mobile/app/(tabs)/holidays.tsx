import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { messageOf } from '../../src/api/errors';
import { useApiData } from '../../src/api/useApiData';
import { Banner, Loading, PageTitle, Screen, Small } from '../../src/ui/components';
import { formatDmy } from '../../src/ui/format';
import { Icon } from '../../src/ui/icons';
import { colors, fonts, radius, space } from '../../src/ui/theme';

interface Holiday {
  id: string;
  date: string;
  name: string;
  holidayType: 'national' | 'regional' | 'company';
  isPaid: boolean;
}

interface Payload {
  year: string;
  today: string;
  holidays: Holiday[];
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const TYPE_LABEL: Record<Holiday['holidayType'], string> = {
  national: 'National',
  regional: 'Regional',
  company: 'Company',
};

/** The website's Holidays screen: the year by month, the next one marked. */
export default function Holidays() {
  const [year, setYear] = useState<number | null>(null);
  const { data, error, loading, reload } = useApiData<Payload>(
    year === null ? '/me/holidays' : `/me/holidays?year=${year}`,
  );
  const shownYear = year ?? Number(data?.year ?? new Date().getFullYear());

  const months = useMemo(() => {
    const groups = new Map<number, Holiday[]>();
    for (const holiday of data?.holidays ?? []) {
      const month = Number(holiday.date.slice(5, 7)) - 1;
      groups.set(month, [...(groups.get(month) ?? []), holiday]);
    }
    return [...groups.entries()].sort((a, b) => a[0] - b[0]);
  }, [data]);
  const next = (data?.holidays ?? []).find((holiday) => holiday.date >= (data?.today ?? ''));

  if (!data && loading) return <Loading />;

  return (
    <Screen onRefresh={() => void reload()} refreshing={loading}>
      <PageTitle>Holidays</PageTitle>
      <View style={styles.yearBar}>
        <Pressable accessibilityLabel="Previous year" onPress={() => setYear(shownYear - 1)} style={styles.yearNav}>
          <Icon name="chevronLeft" color={colors.ink} />
        </Pressable>
        <View style={{ flex: 1, alignItems: 'center' }}>
          <Text style={styles.year}>{shownYear}</Text>
          <Small>
            {data?.holidays.length ?? 0} {data?.holidays.length === 1 ? 'holiday' : 'holidays'}
          </Small>
        </View>
        <Pressable accessibilityLabel="Next year" onPress={() => setYear(shownYear + 1)} style={styles.yearNav}>
          <Icon name="chevronRight" color={colors.ink} />
        </Pressable>
      </View>
      {error ? <Banner tone="error">{messageOf(error)}</Banner> : null}

      {data && months.length === 0 ? (
        <View style={styles.box}>
          <Text style={styles.empty}>
            No holidays are set for {shownYear} yet. Your employer adds them; ask them if you are expecting one.
          </Text>
        </View>
      ) : null}

      {months.map(([month, list]) => (
        <View key={month} style={styles.box}>
          <Text style={styles.monthHead}>{MONTHS[month]}</Text>
          {list.map((holiday, index) => {
            const past = holiday.date < (data?.today ?? '');
            return (
              <View
                key={holiday.id}
                style={[styles.item, index > 0 && styles.itemLine, past && { opacity: 0.55 }]}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={styles.name}>{holiday.name}</Text>
                  <Small>
                    {formatDmy(holiday.date)} · {weekday(holiday.date)}
                  </Small>
                </View>
                <View style={{ alignItems: 'flex-end', gap: 4 }}>
                  {holiday.id === next?.id ? <Text style={styles.next}>Next</Text> : null}
                  <Small color={holiday.isPaid ? colors.ink3 : colors.warn}>
                    {TYPE_LABEL[holiday.holidayType]}
                    {holiday.isPaid ? '' : ' · unpaid'}
                  </Small>
                </View>
              </View>
            );
          })}
        </View>
      ))}
    </Screen>
  );
}

function weekday(date: string): string {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}

const styles = StyleSheet.create({
  yearBar: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  yearNav: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.raised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  year: { fontFamily: fonts.displayBold, fontSize: 26, color: colors.brandInk },
  box: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    overflow: 'hidden',
  },
  empty: { fontFamily: fonts.body, fontSize: 16, color: colors.ink3, padding: space.lg },
  monthHead: {
    fontFamily: fonts.displaySemi,
    fontSize: 17,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: colors.brandInk,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  item: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md },
  itemLine: { borderTopWidth: 1, borderTopColor: colors.line },
  name: { fontFamily: fonts.displayBold, fontSize: 19, color: colors.half },
  next: {
    fontFamily: fonts.bodyMedium,
    fontSize: 12,
    color: colors.brandInk,
    backgroundColor: colors.brandWash,
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 2,
    overflow: 'hidden',
  },
});
