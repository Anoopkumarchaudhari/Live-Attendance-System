import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { LeaveRequestCreate, type LeaveType } from '@liveattendance/shared';
import { api } from '../../src/api/client';
import { messageOf } from '../../src/api/errors';
import { useApiData } from '../../src/api/useApiData';
import { Banner, Body, Button, Card, Field, Loading, PageTitle, Screen } from '../../src/ui/components';
import { RangeCalendar } from '../../src/ui/Calendar';
import { formatWorkDate } from '../../src/ui/format';
import { colors, fonts, radius, space } from '../../src/ui/theme';

/** GET /me/leave (LeaveRequestRow, the fields shown here). */
interface LeaveRequest {
  id: string;
  fromDate: string;
  toDate: string;
  leaveType: LeaveType;
  status: 'pending' | 'approved' | 'rejected';
  reason: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
}

/** GET /me/holidays */
interface HolidaysResponse {
  year: string;
  today: string;
  holidays: { id: string; date: string; name: string; holidayType: string; isPaid: boolean }[];
}

const TYPE_LABEL: Record<LeaveType, string> = { paid: 'Paid leave', unpaid: 'Unpaid leave', sick: 'Sick leave' };
const STATUS: Record<LeaveRequest['status'], { label: string; color: string }> = {
  pending: { label: 'Waiting for approval', color: colors.warn },
  approved: { label: 'Approved', color: colors.present },
  rejected: { label: 'Not approved', color: colors.absent },
};

export default function Leave() {
  const requests = useApiData<{ requests: LeaveRequest[] }>('/me/leave');
  const holidays = useApiData<HolidaysResponse>('/me/holidays');
  const [applying, setApplying] = useState(false);
  const [sent, setSent] = useState<string | null>(null);

  const today = holidays.data?.today ?? new Date().toISOString().slice(0, 10);
  const holidayDays = useMemo(
    () => new Set((holidays.data?.holidays ?? []).map((holiday) => holiday.date)),
    [holidays.data],
  );

  function refresh() {
    void requests.reload();
    void holidays.reload();
  }

  if (!requests.data && requests.loading) return <Loading />;

  return (
    <Screen onRefresh={refresh} refreshing={requests.loading}>
      <PageTitle>Leave</PageTitle>
      {sent ? <Banner tone="success">{sent}</Banner> : null}

      {applying ? (
        <ApplyForm
          today={today}
          holidayDays={holidayDays}
          onCancel={() => setApplying(false)}
          onSent={(text) => {
            setApplying(false);
            setSent(text);
            void requests.reload();
          }}
        />
      ) : (
        <Button
          label="Apply for leave"
          onPress={() => {
            setSent(null);
            setApplying(true);
          }}
        />
      )}

      <Text style={styles.section}>My requests</Text>
      {requests.error ? <Banner tone="error">{messageOf(requests.error)}</Banner> : null}
      {requests.data && requests.data.requests.length === 0 ? (
        <Body muted>You have not asked for leave yet.</Body>
      ) : null}
      {requests.data?.requests.map((request) => (
        <Card key={request.id}>
          <Text style={styles.heading}>{dateRange(request.fromDate, request.toDate)}</Text>
          <Body>
            {TYPE_LABEL[request.leaveType]} · {dayCount(request.fromDate, request.toDate)}
          </Body>
          <Text style={[styles.status, { color: STATUS[request.status].color }]}>
            {STATUS[request.status].label}
            {request.decidedBy && request.status !== 'pending' ? ` by ${request.decidedBy}` : ''}
          </Text>
          {request.reason ? <Body muted>Your reason: {request.reason}</Body> : null}
          {request.decisionNote ? <Body muted>Note: {request.decisionNote}</Body> : null}
        </Card>
      ))}

      <Text style={styles.section}>Holidays {holidays.data?.year ?? ''}</Text>
      {holidays.error && !holidays.data ? (
        <Banner tone="error">{messageOf(holidays.error)}</Banner>
      ) : null}
      {holidays.data && holidays.data.holidays.length === 0 ? (
        <Body muted>No holidays have been added for this year.</Body>
      ) : null}
      {holidays.data?.holidays.length ? (
        <Card>
          {holidays.data.holidays.map((holiday) => {
            const past = holiday.date < today;
            return (
              <View key={holiday.id} style={styles.holiday}>
                <Text style={[styles.holidayDate, past && styles.past]}>{formatWorkDate(holiday.date)}</Text>
                <Text style={[styles.holidayName, past && styles.past]}>
                  {holiday.name}
                  {holiday.isPaid ? '' : ' (unpaid)'}
                </Text>
              </View>
            );
          })}
        </Card>
      ) : null}
    </Screen>
  );
}

function ApplyForm({
  today,
  holidayDays,
  onCancel,
  onSent,
}: {
  today: string;
  holidayDays: ReadonlySet<string>;
  onCancel: () => void;
  onSent: (text: string) => void;
}) {
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [type, setType] = useState<LeaveType | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!from) return setError('Tap the first day of your leave on the calendar.');
    if (!type) return setError('Choose the kind of leave.');
    // The server's own rules, checked first so a mistake is explained here.
    const parsed = LeaveRequestCreate.safeParse({
      fromDate: from,
      toDate: to ?? from,
      leaveType: type,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Check the form.');

    setBusy(true);
    setError(null);
    try {
      await api('/me/leave', { method: 'POST', body: parsed.data });
      onSent(
        `Sent for ${dateRange(parsed.data.fromDate, parsed.data.toDate)}. Your manager will approve it or say no.`,
      );
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <Text style={styles.heading}>Apply for leave</Text>
      <Body muted>Tap the first day, then the last day. For one day, tap it once.</Body>
      <RangeCalendar
        from={from}
        to={to}
        today={today}
        marked={holidayDays}
        onChange={(nextFrom, nextTo) => {
          setFrom(nextFrom);
          setTo(nextTo);
        }}
      />
      {from ? (
        <Body>
          {dateRange(from, to ?? from)} · {dayCount(from, to ?? from)}
        </Body>
      ) : null}

      <View style={styles.chips}>
        {(Object.keys(TYPE_LABEL) as LeaveType[]).map((option) => (
          <Pressable
            key={option}
            accessibilityRole="radio"
            accessibilityState={{ selected: type === option }}
            onPress={() => setType(option)}
            style={[styles.chip, type === option && styles.chipOn]}
          >
            <Text style={[styles.chipText, type === option && styles.chipTextOn]}>{TYPE_LABEL[option]}</Text>
          </Pressable>
        ))}
      </View>

      <Field
        label="Reason (optional)"
        value={reason}
        onChangeText={setReason}
        placeholder="For example: family function"
        multiline
        maxLength={500}
      />
      {error ? <Banner tone="error">{error}</Banner> : null}
      <Button label="Send request" busy={busy} onPress={() => void submit()} />
      <Button label="Cancel" variant="secondary" onPress={onCancel} />
    </Card>
  );
}

function dateRange(from: string, to: string): string {
  return from === to ? formatWorkDate(from) : `${formatWorkDate(from)} to ${formatWorkDate(to)}`;
}

/** Calendar days, both ends counted: what the person picked, not what will be paid. */
function dayCount(from: string, to: string): string {
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  return days === 1 ? '1 day' : `${days} days`;
}

const styles = StyleSheet.create({
  section: { fontSize: 18, fontFamily: fonts.bodyBold, color: colors.ink, marginTop: space.sm },
  heading: { fontSize: 18, fontFamily: fonts.bodyBold, color: colors.ink },
  status: { fontSize: 16, fontFamily: fonts.bodyBold },
  holiday: { flexDirection: 'row', gap: space.md },
  holidayDate: { width: 110, fontFamily: fonts.body, fontSize: 16, color: colors.ink2 },
  holidayName: { flex: 1, fontSize: 16, color: colors.ink, fontFamily: fonts.bodySemi },
  past: { color: colors.ink3, fontFamily: fonts.body },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    minHeight: 44,
    paddingHorizontal: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  chipOn: { backgroundColor: colors.brand, borderColor: colors.brand },
  chipText: { fontSize: 16, color: colors.ink, fontFamily: fonts.bodySemi },
  chipTextOn: { color: colors.onFill },
});
