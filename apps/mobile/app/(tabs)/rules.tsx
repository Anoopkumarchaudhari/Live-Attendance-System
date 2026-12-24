import { messageOf } from '../../src/api/errors';
import { useApiData } from '../../src/api/useApiData';
import { Banner, Button, Group, ListRow, Loading, Screen, Section } from '../../src/ui/components';
import { formatHhMm, formatMinutes, formatMoney } from '../../src/ui/format';
import { punchMode, type MyRules } from '../../src/punch/today';

/** GET /me/rules, with the parts only this screen shows. */
type Rules = MyRules & {
  halfDayAfter: string;
  lateReasonRequired?: boolean;
  minHalfDayMinutes: number;
  paidLeavePerMonth: number;
  defaultPfPercent: string;
  defaultAllowance: string;
};

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * The website's Rules screen: what this person is judged by, in their own words, so
 * nothing about a late mark or a half day comes as a surprise.
 */
export default function RulesScreen() {
  const { data, error, loading, reload } = useApiData<Rules>('/me/rules', { keep: true });

  if (!data && loading) return <Loading />;
  if (!data) {
    return (
      <Screen onRefresh={() => void reload()} refreshing={loading}>
        <Banner tone="error">{messageOf(error)}</Banner>
        <Button label="Try again" onPress={() => void reload()} />
      </Screen>
    );
  }

  const weekOff = data.weekOffDays.map((day) => DAYS[day]).filter(Boolean).join(', ') || 'None';
  const mode = punchMode(data);

  const method =
    mode === 'scan_only' ? 'ID card' : mode === 'face' ? 'Phone and face' : data.phoneWithCard ? 'Phone or ID card' : 'Phone';
  const wifi = data.wifiPunch ? (data.officeWifiNames ?? []).join(', ') : '';
  const fenced = data.geofence.lat !== null && data.requireLocationPunch !== false;

  return (
    <Screen onRefresh={() => void reload()} refreshing={loading}>
      <Section>Your week</Section>
      <Group>
        <ListRow label="Days off" value={weekOff} />
        <ListRow label="Day starts" value={formatHhMm(data.workdayStart)} />
        <ListRow label="Half day after" value={formatHhMm(data.halfDayAfter)} />
        {data.lateReasonRequired !== undefined ? (
          <ListRow label="Late reason" value={data.lateReasonRequired ? 'Required' : 'Optional'} />
        ) : null}
        <ListRow label="Absent after" value={formatHhMm(data.absentAfter)} />
        <ListRow label="Full day" value={formatMinutes(data.minFullDayMinutes)} />
        <ListRow label="Shortest day" value={formatMinutes(data.minHalfDayMinutes)} />
        <ListRow label="Time zone" value={data.timezone} last />
      </Group>

      <Section>Punch</Section>
      <Group>
        <ListRow label="Method" value={method} last={!fenced && !wifi} />
        {wifi ? <ListRow label="Office Wi-Fi" value={wifi} last={!fenced} /> : null}
        {fenced ? (
          <>
            <ListRow label="Office area" value={`${data.geofence.label ? `${data.geofence.label} · ` : ''}${data.geofence.radiusM} m`} />
            <ListRow label="Outside the area" value={data.geofence.strict ? 'Refused' : 'Flagged'} />
            <ListRow label="Check out" value={data.checkoutLocation === false ? 'Anywhere' : 'In the area'} last />
          </>
        ) : null}
      </Group>

      <Section>Leave and pay</Section>
      <Group>
        <ListRow label="Paid leave / month" value={`${data.paidLeavePerMonth} days`} />
        <ListRow label="PF" value={`${data.defaultPfPercent}%`} />
        <ListRow label="Allowance" value={formatMoney(data.defaultAllowance)} last />
      </Group>
    </Screen>
  );
}
