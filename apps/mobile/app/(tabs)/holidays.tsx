import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { messageOf } from '../../src/api/errors';
import { useApiData } from '../../src/api/useApiData';
import { Banner, Loading, Screen, Small } from '../../src/ui/components';
import { Icon } from '../../src/ui/icons';
import { alpha, colors, fonts, radius, space } from '../../src/ui/theme';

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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const TYPE_LABEL: Record<Holiday['holidayType'], string> = {
  national: 'National',
  regional: 'Regional',
  company: 'Company',
};

/** The year's holidays in one list, the next one marked. */
export default function Holidays() {
  const [year, setYear] = useState<number | null>(null);
  const { data, error, loading, reload } = useApiData<Payload>(
    year === null ? '/me/holidays' : `/me/holidays?year=${year}`,
    { keep: true },
  );
  const shownYear = year ?? Number(data?.year ?? new Date().getFullYear());
  const holidays = data?.holidays ?? [];
  const next = holidays.find((holiday) => holiday.date >= (data?.today ?? ''));

  if (!data && loading) return <Loading />;

  return (
    <Screen onRefresh={() => void reload()} refreshing={loading}>
      <View style={styles.yearBar}>
        <Pressable accessibilityRole="button" accessibilityLabel="Previous year" onPress={() => setYear(shownYear - 1)} style={styles.yearNav}>
          <Icon name="chevronLeft" color={colors.brandInk} />
        </Pressable>
        <Text style={styles.year}>{shownYear}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Next year" onPress={() => setYear(shownYear + 1)} style={styles.yearNav}>
          <Icon name="chevronRight" color={colors.brandInk} />
        </Pressable>
      </View>
      {error ? <Banner tone="error">{messageOf(error)}</Banner> : null}

      {data && holidays.length === 0 ? <Small>No holidays set for {shownYear}.</Small> : null}

      {holidays.length > 0 ? (
        <View style={styles.box}>
          {holidays.map((holiday, index) => {
            const past = holiday.date < (data?.today ?? '');
            const date = new Date(`${holiday.date}T00:00:00Z`);
            return (
              <View key={holiday.id} style={[styles.item, index > 0 && styles.itemLine, past && { opacity: 0.55 }]}>
                <View style={styles.date}>
                  <Text style={styles.dateNumber}>{Number(holiday.date.slice(8))}</Text>
                  <Text style={styles.dateMonth}>{MONTHS[date.getUTCMonth()]}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.name}>{holiday.name}</Text>
                  <Text style={styles.sub}>
                    {weekday(holiday.date)}
                    {holiday.id === next?.id ? ' · Next' : ''}
                    {holiday.isPaid ? '' : ' · Unpaid'}
                  </Text>
                </View>
                <Text style={styles.type}>{TYPE_LABEL[holiday.holidayType]}</Text>
              </View>
            );
          })}
        </View>
      ) : null}
    </Screen>
  );
}

function weekday(date: string): string {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}

const styles = StyleSheet.create({
  yearBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 44 },
  yearNav: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.cardLine,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  year: { fontFamily: fonts.bodyBold, fontSize: 17, color: colors.ink },
  box: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.cardLine,
    borderRadius: 14,
    overflow: 'hidden',
  },
  item: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: 14, paddingVertical: 10 },
  itemLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.cardLine },
  date: { width: 40, alignItems: 'center' },
  dateNumber: { fontFamily: fonts.bodyBold, fontSize: 19, lineHeight: 22, color: colors.ink },
  dateMonth: { fontFamily: fonts.body, fontSize: 12, lineHeight: 16, color: colors.ink2 },
  name: { fontFamily: fonts.bodySemi, fontSize: 15, lineHeight: 20, color: colors.ink },
  sub: { fontFamily: fonts.body, fontSize: 13, lineHeight: 18, color: colors.ink2 },
  type: {
    fontFamily: fonts.bodySemi,
    fontSize: 12,
    color: colors.holiday,
    backgroundColor: alpha(colors.holiday, 0.12),
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 4,
    overflow: 'hidden',
  },
});
