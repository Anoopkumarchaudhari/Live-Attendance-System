import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { messageOf } from '../../src/api/errors';
import { useApiData } from '../../src/api/useApiData';
import { printSlip, type SlipPayload } from '../../src/payroll/slip';
import { useUser } from '../../src/session/SessionContext';
import { Banner, Button, Group, ListRow, Loading, MonthSwitcher, Screen, Section } from '../../src/ui/components';
import { formatMinutes, formatMoney, formatWorkDate, localDateOf } from '../../src/ui/format';
import { colors, fonts } from '../../src/ui/theme';

const KIND = {
  present: 'Present',
  half_day: 'Half day',
  paid_leave: 'Paid leave',
  week_off: 'Week off',
  holiday: 'Holiday',
} as const;

/** GET /me/salary (employee.routes.ts): what the screen and the slip show. */
interface SalaryPayload extends SlipPayload {
  today?: string;
  months: (SlipPayload['months'][number] & {
    overtimeRate: string | null;
    unitSalary: string;
    /** Absent from an older API. */
    days?: { date: string; kind: keyof typeof KIND | null; amount: string | null }[];
  })[];
  totals: SlipPayload['totals'] & {
    overtimePay: string;
    grossEarned: string;
    pfAmount: string;
    allowance: string;
  };
}

const WARNING_TEXT: Record<string, string> = {
  NO_SALARY_CONFIGURED: 'No salary set for this month',
  SALARY_STARTS_LATER: 'No salary was set for some earlier days',
  NEGATIVE_PAYABLE_CLAMPED: 'Deductions were more than earnings; pay held at zero',
  ATTENDANCE_EXCEEDS_MONTH: 'Attendance needs correcting',
  HALF_DAYS_EXCEED_PRESENT: 'Half days need checking',
};

/** The website's Payroll screen: the month's days, the pay, and the salary slip. */
export default function Payroll() {
  const user = useUser();
  const [month, setMonth] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  const [slipError, setSlipError] = useState<string | null>(null);
  const { data, error, loading, reload } = useApiData<SalaryPayload>(
    month ? `/me/salary?period=${month}` : '/me/salary',
  );

  if (!data && loading && month === null) return <Loading />;

  const current = (data?.today ?? localDateOf(new Date().toISOString(), user.timezone)).slice(0, 7);
  const shown = month ?? data?.from.slice(0, 7) ?? current;
  const switcher = (
    <MonthSwitcher month={shown} current={current} onChange={(next) => setMonth(next === current ? null : next)} />
  );
  if (!data) {
    return (
      <Screen onRefresh={() => void reload()} refreshing={loading}>
        {switcher}
        {loading ? null : (
          <>
            <Banner tone="error">{messageOf(error)}</Banner>
            <Button label="Try again" onPress={() => void reload()} />
          </>
        )}
      </Screen>
    );
  }

  const { totals, months } = data;
  const configured = totals.payable !== null;
  const money = (value: string) => (configured ? formatMoney(value) : '—');

  const flags = new Set<string>();
  for (const item of months) {
    for (const flag of item.warningFlags) flags.add(flag);
    if (item.monthlySalary === null) flags.add('NO_SALARY_CONFIGURED');
  }

  const tiles: { label: string; value: number; ink: string }[] = [
    { label: 'Working', value: totals.presentDays, ink: colors.present },
    { label: 'Half day', value: totals.halfDays, ink: colors.half },
    { label: 'Absent', value: totals.absentDays, ink: colors.absent },
    { label: 'Leave', value: totals.leaveDays, ink: colors.leave },
    { label: 'Week off', value: totals.weekOffDays, ink: colors.ink },
    { label: 'Holiday', value: totals.holidayDays, ink: colors.holiday },
  ];
  const last = months[months.length - 1];
  const monthly = last?.monthlySalary ?? null;
  // Newest first: what today added is the first thing looked for.
  const earned = [...(last?.days ?? [])].reverse();

  async function slip() {
    if (!data) return;
    setPrinting(true);
    setSlipError(null);
    try {
      await printSlip(data);
    } catch (err) {
      setSlipError(messageOf(err));
    } finally {
      setPrinting(false);
    }
  }

  return (
    <Screen onRefresh={() => void reload()} refreshing={loading}>
      {switcher}
      {error ? <Banner tone="error">{messageOf(error)}</Banner> : null}
      {[...flags].map((flag) => (
        <Banner key={flag} tone="warn">
          {WARNING_TEXT[flag] ?? flag}
        </Banner>
      ))}

      <Section>Days</Section>
      <View style={styles.tiles}>
        {tiles.map((tile) => (
          <View key={tile.label} style={styles.tile}>
            <Text style={styles.tileLabel}>{tile.label}</Text>
            <Text style={[styles.tileValue, { color: tile.ink }]}>{tile.value}</Text>
          </View>
        ))}
      </View>

      <Section>Pay</Section>
      <Group>
        <ListRow label="Monthly salary" value={formatMoney(monthly)} />
        <ListRow label="One day" value={last && monthly ? formatMoney(last.unitSalary) : '—'} />
        <ListRow label={shown === current ? 'Earned till today' : 'Earned'} value={money(totals.grossEarned)} />
        <ListRow
          label={totals.overtimeMinutes > 0 ? `Overtime · ${formatMinutes(totals.overtimeMinutes)}` : 'Overtime'}
          value={money(totals.overtimePay)}
        />
        <ListRow label="PF" value={money(totals.pfAmount)} />
        <ListRow label="Allowance" value={money(totals.allowance)} />
        <ListRow label="Total" value={formatMoney(totals.payable)} />
        <ListRow
          label={printing ? 'Preparing slip…' : 'Download slip'}
          icon="download"
          color={colors.brandInk}
          onPress={printing ? () => {} : () => void slip()}
          last
        />
      </Group>
      {slipError ? <Banner tone="error">{slipError}</Banner> : null}

      {configured && earned.length > 0 ? (
        <>
          <Section>Day by day</Section>
          <Group>
            {earned.map((day, index) => (
              <ListRow
                key={day.date}
                label={`${formatWorkDate(day.date)} · ${day.kind ? KIND[day.kind] : 'Overtime'}`}
                value={formatMoney(day.amount)}
                last={index === earned.length - 1}
              />
            ))}
          </Group>
        </>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: {
    width: '31%',
    flexGrow: 1,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.cardLine,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  tileLabel: { fontFamily: fonts.body, fontSize: 13, lineHeight: 18, color: colors.ink2 },
  tileValue: { fontFamily: fonts.bodyBold, fontSize: 24, lineHeight: 30 },
});
