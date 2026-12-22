import { messageOf } from '../../src/api/errors';
import { useApiData } from '../../src/api/useApiData';
import { Banner, Body, Button, Card, Loading, PageTitle, Row, Screen, Small } from '../../src/ui/components';
import { formatHhMm, formatMinutes, formatMoney } from '../../src/ui/format';
import { punchMode, type MyRules } from '../../src/punch/today';

/** GET /me/rules, with the parts only this screen shows. */
type Rules = MyRules & {
  halfDayAfter: string;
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
  const { data, error, loading, reload } = useApiData<Rules>('/me/rules');

  if (!data && loading) return <Loading />;
  if (!data) {
    return (
      <Screen onRefresh={() => void reload()} refreshing={loading}>
        <PageTitle>Rules</PageTitle>
        <Banner tone="error">{messageOf(error)}</Banner>
        <Button label="Try again" onPress={() => void reload()} />
      </Screen>
    );
  }

  const weekOff = data.weekOffDays.map((day) => DAYS[day]).filter(Boolean).join(', ') || 'None';
  const mode = punchMode(data);

  return (
    <Screen onRefresh={() => void reload()} refreshing={loading}>
      <PageTitle>Rules</PageTitle>

      <Card title="Your week">
        <Row label="Days off" value={weekOff} />
        <Row label="Day starts" value={formatHhMm(data.workdayStart)} />
        <Row label="Half day if you arrive after" value={formatHhMm(data.halfDayAfter)} />
        <Row label="Arriving after that" value="Needs a reason, typed when you check in" />
        <Row label="Absent if you arrive after" value={formatHhMm(data.absentAfter)} />
        <Row label="A full day needs" value={formatMinutes(data.minFullDayMinutes)} />
        <Row label="Less than this counts as nothing" value={formatMinutes(data.minHalfDayMinutes)} />
        <Row label="Times shown in" value={data.timezone} />
      </Card>

      <Card title="How you punch">
        <Body muted>
          {mode === 'scan_only'
            ? 'Your card is scanned at the gate when you arrive and when you leave. Nothing to do on the phone.'
            : mode === 'face'
              ? 'You check in on the phone, and it checks your face against your profile photo.'
              : data.requireLocationPunch === false
                ? 'One tap on the phone records your attendance. No camera, and no location check.'
                : 'One tap on the phone records your attendance. Your location is checked against the office area.'}
        </Body>
        {data.wifiPunch && (data.officeWifiNames ?? []).length > 0 ? (
          <Small>
            On the office Wi-Fi ({(data.officeWifiNames ?? []).join(', ')}) the app can check you in by itself.
          </Small>
        ) : null}
        {data.phoneWithCard ? <Small>No phone with you? Your ID card works too, scanned at the gate.</Small> : null}
      </Card>

      <Card title="Where you can punch">
        {data.geofence.lat === null ? (
          <Body muted>No office area has been set, so your location is not checked.</Body>
        ) : (
          <>
            <Row label="Area" value={data.geofence.label ?? 'Office'} />
            <Row label="You must be within" value={`${data.geofence.radiusM} m`} />
            <Row
              label="Outside the area"
              value={data.geofence.strict ? 'The punch is refused' : 'The punch is recorded and flagged'}
            />
            {data.checkoutLocation === false ? (
              <Row label="Checking out" value="Allowed from anywhere" />
            ) : null}
            <Small>
              Phone GPS is usually accurate to 5–20 m. If a punch is refused, move into the open and give
              the signal a few seconds to settle — the message will tell you how far away you are.
            </Small>
          </>
        )}
      </Card>

      <Card title="Leave and pay">
        <Row label="Paid leave per month" value={`${data.paidLeavePerMonth} days`} />
        <Row label="Default PF" value={`${data.defaultPfPercent}%`} />
        <Row label="Default allowance" value={formatMoney(data.defaultAllowance)} />
        <Small>
          Your own salary, PF and allowance are on your profile. These are the company defaults applied
          to new joiners.
        </Small>
      </Card>
    </Screen>
  );
}
