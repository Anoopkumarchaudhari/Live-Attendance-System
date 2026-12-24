import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { LeaveRequestCreate, type LeaveType } from '@liveattendance/shared';
import { api } from '../../src/api/client';
import { messageOf } from '../../src/api/errors';
import { useFormError } from '../../src/api/recover';
import { useApiData } from '../../src/api/useApiData';
import { Banner, Body, Button, Card, Field, Loading, Screen, Segmented } from '../../src/ui/components';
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
  pending: { label: 'Waiting', color: colors.warn },
  approved: { label: 'Approved', color: colors.present },
  rejected: { label: 'Not approved', color: colors.absent },
};

const VIEWS = [
  { key: 'apply', label: 'Apply' },
  { key: 'requests', label: 'My requests' },
] as const;

export default function Leave() {
  const requests = useApiData<{ requests: LeaveRequest[] }>('/me/leave', { keep: true });
  const holidays = useApiData<HolidaysResponse>('/me/holidays', { keep: true });
  const [view, setView] = useState<'apply' | 'requests'>('apply');
  const [sent, setSent] = useState<string | null>(null);
  const [form, setForm] = useState(0);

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
      <Segmented options={VIEWS} value={view} onChange={setView} />
      {sent ? <Banner tone="success">{sent}</Banner> : null}

      {view === 'apply' ? (
        <ApplyForm
          key={form}
          today={today}
          holidayDays={holidayDays}
          onSent={(text) => {
            setSent(text);
            setForm((n) => n + 1);
            setView('requests');
            void requests.reload();
          }}
        />
      ) : (
        <>
          {requests.error ? <Banner tone="error">{messageOf(requests.error)}</Banner> : null}
          {requests.data && requests.data.requests.length === 0 ? <Body muted>No requests yet.</Body> : null}
          {requests.data?.requests.length ? (
            <View style={styles.list}>
              {requests.data.requests.map((request, index) => (
                <View key={request.id} style={[styles.request, index > 0 && styles.requestLine]}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.heading}>{dateRange(request.fromDate, request.toDate)}</Text>
                    <Text style={styles.sub}>
                      {TYPE_LABEL[request.leaveType]} · {dayCount(request.fromDate, request.toDate)}
                    </Text>
                    {request.reason ? <Text style={styles.sub}>“{request.reason}”</Text> : null}
                    {request.decisionNote ? <Text style={styles.sub}>{request.decisionNote}</Text> : null}
                  </View>
                  <Text style={[styles.status, { color: STATUS[request.status].color }]}>{STATUS[request.status].label}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </>
      )}
    </Screen>
  );
}

function ApplyForm({
  today,
  holidayDays,
  onSent,
}: {
  today: string;
  holidayDays: ReadonlySet<string>;
  onSent: (text: string) => void;
}) {
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [type, setType] = useState<LeaveType | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useFormError();

  async function submit() {
    if (!from) return setError('Choose the days.');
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
      onSent(`Sent · ${dateRange(parsed.data.fromDate, parsed.data.toDate)}`);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Card>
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
      </Card>
      {from ? (
        <View style={styles.picked}>
          <Text style={styles.sub}>{dateRange(from, to ?? from)}</Text>
          <Text style={styles.heading}>{dayCount(from, to ?? from)}</Text>
        </View>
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
        label="Reason"
        value={reason}
        onChangeText={setReason}
        multiline
        maxLength={500}
      />
      {error ? <Banner tone="error">{error}</Banner> : null}
      <Button label="Send request" busy={busy} onPress={() => void submit()} />
    </>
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
  list: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.cardLine,
    overflow: 'hidden',
  },
  request: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingHorizontal: 14, paddingVertical: 10 },
  requestLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.cardLine },
  heading: { fontSize: 15, lineHeight: 20, fontFamily: fonts.bodySemi, color: colors.ink },
  sub: { fontSize: 13, lineHeight: 18, fontFamily: fonts.body, color: colors.ink2 },
  status: { fontSize: 13, fontFamily: fonts.bodySemi },
  picked: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 4 },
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
  chipText: { fontSize: 15, color: colors.ink, fontFamily: fonts.bodySemi },
  chipTextOn: { color: colors.onBrand },
});
