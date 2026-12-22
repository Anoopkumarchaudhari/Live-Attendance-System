import { useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { messageOf } from '../../src/api/errors';
import { useApiData } from '../../src/api/useApiData';
import { WEB_URL } from '../../src/config';
import { Banner, Button, Card, Eyebrow, Loading, MonthSwitcher, Screen, Small, monthName } from '../../src/ui/components';
import { formatMinutes, formatMoney } from '../../src/ui/format';
import { colors, fonts, radius, space } from '../../src/ui/theme';

/** GET /me/salary (employee.routes.ts): the parts the screen shows. */
interface SalaryMonth {
  period: string;
  monthlySalary: string | null;
  presentDays: number;
  overtimeMinutes: number;
  overtimePay: string;
  overtimeRate: string | null;
  grossEarned: string;
  pfAmount: string;
  allowance: string;
  payable: string | null;
  warningFlags: string[];
}

interface SalaryPayload {
  from: string;
  to: string;
  today?: string;
  months: SalaryMonth[];
  totals: {
    presentDays: number;
    halfDays: number;
    absentDays: number;
    leaveDays: number;
    paidLeaveDays: number;
    weekOffDays: number;
    holidayDays: number;
    overtimeMinutes: number;
    overtimePay: string;
    grossEarned: string;
    pfAmount: string;
    allowance: string;
    payable: string | null;
  };
}

const WARNING_TEXT: Record<string, string> = {
  NO_SALARY_CONFIGURED:
    'No salary has been set for this period, so there is no figure to report. Ask your employer to set one.',
  NEGATIVE_PAYABLE_CLAMPED:
    'Deductions came to more than the earnings, so the payable was held at zero rather than going negative.',
  ATTENDANCE_EXCEEDS_MONTH:
    'The recorded days add up to more than the month is long. The attendance needs correcting before this figure can be trusted.',
  HALF_DAYS_EXCEED_PRESENT:
    'More half days were recorded than present days, which should not be possible. The counts need checking.',
};

/**
 * The website's Payroll screen: the month in eight figures, overtime, and the total.
 * The printable salary slip stays on the website for now: one button away.
 */
export default function Payroll() {
  const [month, setMonth] = useState<string | null>(null);
  const { data, error, loading, reload } = useApiData<SalaryPayload>(
    month ? `/me/salary?period=${month}` : '/me/salary',
  );

  if (!data && loading) return <Loading />;
  if (!data) {
    return (
      <Screen onRefresh={() => void reload()} refreshing={loading}>
        <Banner tone="error">{messageOf(error)}</Banner>
        <Button label="Try again" onPress={() => void reload()} />
      </Screen>
    );
  }

  const current = (data.today ?? data.to).slice(0, 7);
  const shown = month ?? data.from.slice(0, 7);
  const { totals, months } = data;
  const configured = totals.payable !== null;

  const flags = new Set<string>();
  for (const item of months) {
    for (const flag of item.warningFlags) flags.add(flag);
    if (item.monthlySalary === null) flags.add('NO_SALARY_CONFIGURED');
  }

  const cells: { label: string; value: string | number; ink?: string; note?: string }[] = [
    { label: 'Working days', value: totals.presentDays, ink: colors.present },
    { label: 'Half day', value: totals.halfDays, ink: colors.half },
    { label: 'Absent', value: totals.absentDays, ink: colors.absent },
    {
      label: 'Leave',
      value: totals.leaveDays,
      ink: colors.leave,
      ...(totals.leaveDays > 0 ? { note: `${totals.paidLeaveDays} paid` } : {}),
    },
    { label: 'Week offs', value: totals.weekOffDays },
    { label: 'Holidays', value: totals.holidayDays },
    { label: 'Allowance', value: configured ? formatMoney(totals.allowance) : '—' },
    { label: 'PF', value: configured ? formatMoney(totals.pfAmount) : '—', ...(configured ? { note: 'Deducted' } : {}) },
  ];

  return (
    <Screen onRefresh={() => void reload()} refreshing={loading}>
      <MonthSwitcher month={shown} current={current} onChange={(next) => setMonth(next === current ? null : next)} />
      {error ? <Banner tone="error">{messageOf(error)}</Banner> : null}
      <Button
        label="Download slip"
        fit
        onPress={() => void Linking.openURL(`${WEB_URL}/employee/salary`)}
      />

      {[...flags].map((flag) => (
        <Banner key={flag} tone="warn">
          {WARNING_TEXT[flag] ?? flag}
        </Banner>
      ))}

      <View style={styles.tiles}>
        {cells.map((cell) => (
          <View key={cell.label} style={styles.tile}>
            <Eyebrow>{cell.label}</Eyebrow>
            <Text style={[styles.tileValue, cell.ink ? { color: cell.ink } : null]}>{cell.value}</Text>
            {cell.note ? <Small>{cell.note}</Small> : null}
          </View>
        ))}
      </View>

      {totals.overtimeMinutes > 0 ? (
        <View style={styles.line}>
          <View style={{ flex: 1 }}>
            <Text style={styles.lineTitle}>Overtime</Text>
            <Small>
              {formatMinutes(totals.overtimeMinutes)} approved
              {months[months.length - 1]?.overtimeRate
                ? ` · at ${formatMoney(months[months.length - 1]?.overtimeRate ?? null)} an hour`
                : ' · by salary'}
            </Small>
          </View>
          <Text style={styles.lineValue}>{configured ? `+ ${formatMoney(totals.overtimePay)}` : '—'}</Text>
        </View>
      ) : null}

      {months.length > 0 ? (
        <Card title={`Total for ${monthName(shown)}`}>
          <Row label="Earned" value={configured ? formatMoney(totals.grossEarned) : '—'} />
          {configured && Number(totals.allowance) > 0 ? <Row label="Allowance" value={`+ ${formatMoney(totals.allowance)}`} /> : null}
          {configured && Number(totals.pfAmount) > 0 ? <Row label="PF" value={`− ${formatMoney(totals.pfAmount)}`} /> : null}
          <View style={styles.totalRow}>
            <Text style={styles.totalLabel}>Total salary</Text>
            <Text style={styles.totalValue}>{formatMoney(totals.payable)}</Text>
          </View>
        </Card>
      ) : (
        <Card title="Nothing to show">
          <Small>There is no attendance in this period.</Small>
        </Card>
      )}
    </Screen>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md },
  tile: {
    width: '47%',
    flexGrow: 1,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.cardLine,
    borderRadius: radius.lg,
    padding: space.lg,
    gap: space.sm,
  },
  tileValue: { fontFamily: fonts.bodySemi, fontSize: 28, color: colors.ink },
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    paddingHorizontal: 20,
    paddingVertical: space.md,
  },
  lineTitle: {
    fontFamily: fonts.displaySemi,
    fontSize: 17,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: colors.ink,
  },
  lineValue: { fontFamily: fonts.bodySemi, fontSize: 22, color: colors.ink },
  row: { flexDirection: 'row', justifyContent: 'space-between' },
  rowLabel: { fontFamily: fonts.body, fontSize: 16, color: colors.ink3 },
  rowValue: { fontFamily: fonts.bodyMedium, fontSize: 16, color: colors.ink },
  totalRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingTop: space.md,
  },
  totalLabel: { fontFamily: fonts.bodySemi, fontSize: 17, color: colors.ink },
  totalValue: { fontFamily: fonts.bodySemi, fontSize: 28, color: colors.ink },
});
