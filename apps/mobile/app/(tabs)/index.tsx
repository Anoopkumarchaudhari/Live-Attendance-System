import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Linking, StyleSheet, Text, View } from 'react-native';
import type { WifiEvidence } from '@liveattendance/shared';
import { useRouter } from 'expo-router';
import { api } from '../../src/api/client';
import { ApiError, isUnreachable, messageOf } from '../../src/api/errors';
import { useApiData } from '../../src/api/useApiData';
import { WEB_URL } from '../../src/config';
import type { Notices } from '../../src/notices/types';
import { positionForPunch } from '../../src/punch/location';
import {
  discard,
  enqueue,
  flush,
  outbox,
  queueOf,
  retryWithLateReason,
  type QueuedPunch,
} from '../../src/punch/outbox';
import { newPunch, sendPunch, type Punch, type PunchResponse } from '../../src/punch/punch';
import {
  checkoutAvailableIn,
  punchMode,
  todayState,
  type AttendanceResponse,
  type MyRules,
  type TodayState,
} from '../../src/punch/today';
import { useOutbox, useOutboxDrain } from '../../src/punch/useOutbox';
import { cancelCheckoutReminder, scheduleCheckoutReminder } from '../../src/auto/notify';
import { syncAuto } from '../../src/auto/setup';
import { autoCheckInAllowed } from '../../src/auto/window';
import { currentWifi } from '../../src/wifi/currentWifi';
import { useAutoCheckIn } from '../../src/wifi/useAutoCheckIn';
import { useSession, useUser } from '../../src/session/SessionContext';
import { UpdateCard } from '../../src/update/UpdateViews';
import { Banner, Body, Button, Card, Loading, Screen, Title } from '../../src/ui/components';
import { formatMinutes, formatTime, formatWorkDate, localDateOf } from '../../src/ui/format';
import { LeaveTimeSheet, ReasonSheet } from '../../src/ui/sheets';
import { colors, space } from '../../src/ui/theme';

type Note = { tone: 'error' | 'success' | 'warn' | 'info'; text: string; action?: 'settings' | 'website' };

/** Refusals the app can't resolve: face check-in is on the website until a later update. */
const FACE_CODES = new Set([
  'FACE_CHECK_REQUIRED',
  'FACE_ENROLMENT_REQUIRED',
  'PUNCH_PHOTO_REQUIRED',
  'FACE_NOT_LIVE',
  'FACE_MISMATCH',
  'FACE_REPLAY',
]);

/** Which question sheet is open, and what it is about. */
type Asking =
  | { kind: 'late'; punch: Punch }
  | { kind: 'lateQueued'; entry: QueuedPunch }
  | { kind: 'editLate'; attendanceId: string; text: string }
  | { kind: 'leftAt'; ask: NonNullable<Notices['checkoutAsk']> };

export default function Today() {
  const user = useUser();
  const router = useRouter();
  const { state: session } = useSession();
  const attendance = useApiData<AttendanceResponse>('/me/attendance');
  const rules = useApiData<MyRules>('/me/rules');
  const notices = useApiData<Notices>('/me/notices');
  const queue = useOutbox(user.id);
  useOutboxDrain(user.id, queue.pending.length);

  const [busy, setBusy] = useState<'in' | 'out' | 'sheet' | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // Held punches count as made: they are on the phone, waiting only for a late reason.
  const inLine = [...queue.pending, ...queue.held];
  const queued = inLine
    .sort((a, b) => a.punchedAt.localeCompare(b.punchedAt))
    .map((entry) => ({
    direction: entry.direction,
    punchedAt: entry.punchedAt,
    workDate: localDateOf(entry.punchedAt, user.timezone),
  }));
  const today: TodayState | null = attendance.data ? todayState(attendance.data, queued) : null;
  const cooldownMs = today ? checkoutAvailableIn(today, now) : 0;
  const todayRow = attendance.data?.rows.find((row) => row.workDate === attendance.data?.today);

  // A clock for "working 3h 10m", and every second while the check-out cooldown runs.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), cooldownMs > 0 ? 1_000 : 30_000);
    return () => clearInterval(timer);
  }, [cooldownMs > 0]);

  // A queued punch has just reached the server: show the day as the server has it.
  const sentBefore = useRef(queue.pending.length);
  useEffect(() => {
    if (queue.pending.length < sentBefore.current) void attendance.reload();
    sentBefore.current = queue.pending.length;
  }, [queue.pending.length, attendance.reload]);

  const refresh = useCallback(() => {
    void attendance.reload();
    void rules.reload();
    void notices.reload();
    void flush(user.id);
  }, [attendance.reload, rules.reload, notices.reload, user.id]);

  function closeSheet() {
    setAsking(null);
    setSheetError(null);
  }

  function keptOnPhone(punch: Punch) {
    closeSheet();
    setNote({
      tone: 'success',
      text: `${didText(punch, user.timezone)} Saved on this phone with the time you tapped. It will be sent by itself when you have signal.`,
    });
  }

  /** Sends a punch made at the tap. With no signal, it is kept on the phone instead. */
  /**
   * `gpsFallback`: for a QUICK punch (office Wi-Fi, or check-out off the area), what to do
   * when the server needed GPS after all and the quick fix was not good enough: take a
   * proper fix and try once more, instead of showing the refusal.
   */
  async function deliver(
    punch: Punch,
    opts: { auto?: boolean; gpsFallback?: () => Promise<void> } = {},
  ) {
    /*
     * IN ORDER. With a punch still on the phone (a check-in made offline), this one goes
     * behind it, or the server would get a check-out before the check-in it ends.
     */
    if (inLine.length > 0) {
      await flush(user.id);
      const after = queueOf(outbox.getSnapshot().entries, user.id);
      if (after.pending.length + after.held.length > 0) {
        await enqueue(punch, user.id);
        keptOnPhone(punch);
        return;
      }
    }
    try {
      const result = await sendPunch(punch);
      closeSheet();
      setNote(successNote(punch, result, user.timezone, rules.data, opts.auto === true));
      void attendance.reload();
    } catch (err) {
      if (
        opts.gpsFallback &&
        err instanceof ApiError &&
        (err.code === 'LOW_GPS_ACCURACY' || err.code === 'OUTSIDE_GEOFENCE')
      ) {
        await opts.gpsFallback();
        return;
      }
      if (isUnreachable(err)) {
        await enqueue(punch, user.id);
        keptOnPhone(punch);
        return;
      }
      if (err instanceof ApiError && err.code === 'LATE_REASON_REQUIRED') {
        // Nothing was recorded. Ask why, then send the same punch with the reason.
        setAsking({ kind: 'late', punch });
        return;
      }
      if (asking) {
        setSheetError(messageOf(err));
        return;
      }
      if (err instanceof ApiError && FACE_CODES.has(err.code)) {
        setNote({ tone: 'error', text: err.message, action: 'website' });
        return;
      }
      setNote({ tone: 'error', text: messageOf(err) });
    }
  }

  /**
   * One punch: the Wi-Fi and the position, read at the tap.
   *
   * QUICK when GPS is not what will decide it: on one of the office's Wi-Fi names (the
   * server may trust the router), or a check-out the owner lets off the area. Then any
   * recent fix will do and the punch goes in about a second. If the server needed GPS
   * after all, it is tried again once with a proper fix.
   *
   * `auto`: the check-in made by itself on office Wi-Fi. It never asks for a permission
   * and says what happened in a sentence that does not sound like an error.
   */
  async function punch(direction: 'in' | 'out', auto: WifiEvidence | null = null) {
    setBusy(direction);
    setNote(null);
    try {
      const names = rules.data?.wifiPunch ? (rules.data.officeWifiNames ?? []) : [];
      let wifi = auto ?? (await currentWifi());
      const onOfficeName = wifi !== null && names.includes(wifi.ssid);
      const offArea = direction === 'out' && rules.data?.checkoutLocation === false;
      const quick = onOfficeName || offArea;

      const take = async (precise: boolean) => {
        const position = await positionForPunch({ quick: !precise, ask: auto === null });
        if (!position.ok) {
          setNote(
            auto
              ? { tone: 'info', text: 'You are on the office Wi-Fi. Tap CHECK IN to check in.' }
              : {
                  tone: 'error',
                  text: position.message,
                  ...(position.reason === 'blocked' ? { action: 'settings' as const } : {}),
                },
          );
          return null;
        }
        // The first punch ever asks for location just above, and Android only names the
        // Wi-Fi once it is granted: read it again if it was not readable before.
        wifi ??= await currentWifi();
        return newPunch(direction, position.coords, wifi);
      };

      const first = await take(!quick);
      if (!first) return;
      await deliver(first, {
        auto: auto !== null,
        ...(quick
          ? {
              gpsFallback: async () => {
                const again = await take(true);
                if (again) await deliver(again, { auto: auto !== null });
              },
            }
          : {}),
      });
    } finally {
      setBusy(null);
    }
  }

  async function answerSheet(run: () => Promise<void>) {
    setBusy('sheet');
    setSheetError(null);
    try {
      await run();
    } finally {
      setBusy(null);
    }
  }

  function submitReason(reason: string) {
    if (!asking) return;
    void answerSheet(async () => {
      if (asking.kind === 'late') {
        await deliver({ ...asking.punch, lateReason: reason });
      } else if (asking.kind === 'lateQueued') {
        await retryWithLateReason(asking.entry.clientEventId, reason);
        closeSheet();
        setNote({ tone: 'success', text: 'Reason added. Sending your check-in now.' });
        void flush(user.id);
      } else if (asking.kind === 'editLate') {
        try {
          await api(`/me/attendance/${asking.attendanceId}/late-reason`, {
            method: 'PUT',
            body: { reason },
          });
          closeSheet();
          setNote({ tone: 'success', text: 'Your reason was changed.' });
          void attendance.reload();
        } catch (err) {
          setSheetError(messageOf(err));
        }
      }
    });
  }

  function submitLeftAt(lastOut: string, text: string) {
    if (asking?.kind !== 'leftAt') return;
    const { attendanceId } = asking.ask;
    void answerSheet(async () => {
      try {
        await api(`/me/attendance/${attendanceId}/checkout-claim`, {
          method: 'POST',
          body: { lastOut, ...(text ? { note: text } : {}) },
        });
        closeSheet();
        setNote({ tone: 'success', text: 'Sent. Your manager will check the time and confirm it.' });
        void notices.reload();
      } catch (err) {
        setSheetError(messageOf(err));
      }
    });
  }

  function confirmCheckOut() {
    Alert.alert('Check out now?', "This ends your working day. You can't check in again today.", [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Check out', style: 'destructive', onPress: () => void punch('out') },
    ]);
  }

  // Fresh rules: keep what the app reads with the screen closed in step (phase 5).
  useEffect(() => {
    if (rules.data) void syncAuto(user.id, rules.data);
  }, [rules.data, user.id]);

  // "Forgot to check out?" on the phone itself, a full day plus the company's grace after
  // the check-in, whichever way the check-in was made. Gone once checked out.
  const firstIn = today?.kind === 'live' ? today.firstIn : null;
  const finished = today?.kind === 'checked_out' || today?.kind === 'not_started';
  useEffect(() => {
    if (firstIn && rules.data) {
      void scheduleCheckoutReminder(firstIn, rules.data.minFullDayMinutes, rules.data.checkoutReminderMinutes ?? 0);
    } else if (finished) {
      void cancelCheckoutReminder();
    }
  }, [firstIn, finished, rules.data]);

  // Back to the front: the day may have changed, or a colleague's phone checked them in.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') refresh();
    });
    return () => subscription.remove();
  }, [refresh]);

  useAutoCheckIn({
    enabled:
      rules.data !== null &&
      rules.data.wifiPunch === true &&
      punchMode(rules.data) === 'phone' &&
      today?.kind === 'not_started' &&
      // A working day, from two hours before the start (window.ts), as with the app closed.
      autoCheckInAllowed(rules.data, new Date(now), rules.data.timezone) &&
      // Not on a holiday: someone dropping by the office is not arriving for work.
      !(notices.data?.holidays ?? []).some((holiday) => holiday.daysAway === 0) &&
      !attendance.error &&
      busy === null &&
      asking === null,
    names: rules.data?.officeWifiNames ?? [],
    userId: user.id,
    today: attendance.data?.today ?? null,
    run: (wifi) => void punch('in', wifi),
  });

  if (!attendance.data && attendance.loading) return <Loading />;

  const mode = rules.data ? punchMode(rules.data) : 'phone';
  const firstName = user.name.split(' ')[0] ?? user.name;
  const info = notices.data;

  return (
    <Screen onRefresh={refresh} refreshing={attendance.loading}>
      <View style={styles.header}>
        <Title>Hello, {firstName}</Title>
        <Body muted>
          {user.companyName}
          {attendance.data ? ` · ${formatWorkDate(attendance.data.today)}` : ''}
        </Body>
      </View>

      {session.kind === 'signedIn' && session.offline ? (
        <Banner tone="warn">You are offline. You can still check in: it is saved on this phone.</Banner>
      ) : null}
      {attendance.error && !attendance.data ? (
        <Banner tone="error">{messageOf(attendance.error)}</Banner>
      ) : null}

      {info?.announcement ? (
        <Card>
          <Text style={styles.urgent}>Important notice</Text>
          <Text style={styles.heading}>{info.announcement.title}</Text>
          <Body>{info.announcement.body}</Body>
          <Body muted>From {info.announcement.writtenBy}</Body>
          <Button
            label="I have read this"
            variant="secondary"
            onPress={() => {
              const id = info.announcement?.id;
              if (!id) return;
              void api(`/me/announcements/${id}/read`, { method: 'POST' })
                .then(() => notices.reload())
                .catch((err: unknown) => setNote({ tone: 'error', text: messageOf(err) }));
            }}
          />
        </Card>
      ) : null}

      {info?.holidays.map((holiday) => (
        <Banner key={holiday.id} tone="info">
          {holiday.daysAway === 0 ? 'Today' : holiday.daysAway === 1 ? 'Tomorrow' : formatWorkDate(holiday.date)}{' '}
          is a holiday: {holiday.name}
          {holiday.isPaid ? '' : ' (unpaid)'}.
        </Banner>
      ))}

      {info?.checkoutAsk ? (
        <Card>
          <Text style={styles.heading}>
            You did not check out on {formatWorkDate(info.checkoutAsk.workDate)}
          </Text>
          <Body>Tell your manager what time you left, so the day is counted correctly.</Body>
          <Button
            label="Tell what time I left"
            onPress={() => info.checkoutAsk && setAsking({ kind: 'leftAt', ask: info.checkoutAsk })}
          />
        </Card>
      ) : null}

      {queue.failed.map((entry) => (
        <FailedPunch
          key={entry.clientEventId}
          entry={entry}
          timezone={user.timezone}
          onAddReason={() => setAsking({ kind: 'lateQueued', entry })}
          onDismiss={() => void discard(entry.clientEventId)}
        />
      ))}

      {today ? (
        <Card>
          <DayStatus today={today} timezone={user.timezone} now={now} />

          {queue.pending.length > 0 ? (
            <View style={styles.note}>
              <Banner tone="info">
                {queue.pending.length === 1
                  ? '1 punch is saved on this phone'
                  : `${queue.pending.length} punches are saved on this phone`}{' '}
                and will be sent by itself when you have signal.
              </Banner>
              <Button label="Send now" variant="secondary" onPress={() => void flush(user.id)} />
            </View>
          ) : null}

          {mode === 'scan_only' ? (
            <Banner tone="info">
              Your company records attendance by scanning your card at the gate. Show your card
              there to check in and out.
            </Banner>
          ) : mode === 'face' ? (
            <>
              <Banner tone="info">
                Your company checks your face when you check in. That is coming to the Vision app
                in a later update. Until then, check in on the website.
              </Banner>
              <Button label="Open the website" onPress={() => void Linking.openURL(WEB_URL)} />
            </>
          ) : today.kind === 'not_started' ? (
            <Button
              label="CHECK IN"
              variant="checkin"
              tall
              busy={busy === 'in'}
              disabled={busy !== null}
              onPress={() => void punch('in')}
            />
          ) : today.kind === 'live' ? (
            <Button
              label={
                cooldownMs > 0 ? `Check out in ${Math.ceil(cooldownMs / 1000)} s` : 'CHECK OUT'
              }
              variant="checkout"
              tall
              disabled={cooldownMs > 0 || busy !== null}
              busy={busy === 'out'}
              onPress={confirmCheckOut}
            />
          ) : null}

          {todayRow?.lateReason ? (
            <View style={styles.note}>
              <Body muted>Your reason for being late: {todayRow.lateReason.text}</Body>
              {todayRow.lateReason.editable ? (
                <Button
                  label="Change reason"
                  variant="secondary"
                  onPress={() =>
                    todayRow.lateReason &&
                    setAsking({ kind: 'editLate', attendanceId: todayRow.id, text: todayRow.lateReason.text })
                  }
                />
              ) : null}
            </View>
          ) : null}
        </Card>
      ) : null}

      {note ? (
        <View style={styles.note}>
          <Banner tone={note.tone}>{note.text}</Banner>
          {note.action === 'settings' ? (
            <Button label="Open settings" variant="secondary" onPress={() => void Linking.openSettings()} />
          ) : null}
          {note.action === 'website' ? (
            <Button label="Open the website" variant="secondary" onPress={() => void Linking.openURL(WEB_URL)} />
          ) : null}
        </View>
      ) : null}

      <Button
        label={info && info.unread > 0 ? `Notices (${info.unread} new)` : 'Notices'}
        variant="secondary"
        onPress={() => router.push('/announcements')}
      />

      {/* Never in the middle of a punch: only once nothing is in flight or being asked. */}
      {busy === null && asking === null ? <UpdateCard /> : null}

      <ReasonSheet
        visible={asking?.kind === 'late' || asking?.kind === 'lateQueued'}
        title="You are late today"
        text="Your manager asks for a reason when you arrive this late. Write it in a few words."
        submitLabel="Check in"
        busy={busy === 'sheet'}
        error={sheetError}
        onCancel={closeSheet}
        onSubmit={submitReason}
      />
      <ReasonSheet
        visible={asking?.kind === 'editLate'}
        title="Change your reason"
        text="You can change it until the end of today."
        submitLabel="Save"
        initial={asking?.kind === 'editLate' ? asking.text : ''}
        busy={busy === 'sheet'}
        error={sheetError}
        onCancel={closeSheet}
        onSubmit={submitReason}
      />
      <LeaveTimeSheet
        visible={asking?.kind === 'leftAt'}
        workDate={asking?.kind === 'leftAt' ? asking.ask.workDate : (attendance.data?.today ?? '')}
        firstIn={asking?.kind === 'leftAt' ? asking.ask.firstIn : null}
        timezone={user.timezone}
        busy={busy === 'sheet'}
        error={sheetError}
        onCancel={closeSheet}
        onSubmit={submitLeftAt}
      />
    </Screen>
  );
}

function DayStatus({ today, timezone, now }: { today: TodayState; timezone: string; now: number }) {
  switch (today.kind) {
    case 'not_started':
      return <Body>You have not checked in today.</Body>;
    case 'leave':
      return <Body>You are on leave today.</Body>;
    case 'live': {
      const worked = (now - new Date(today.firstIn).getTime()) / 60_000;
      return (
        <View style={styles.status}>
          <Text style={[styles.big, { color: colors.present }]}>Working</Text>
          <Body>
            Checked in {today.overnight ? `${formatWorkDate(today.workDate)}, ` : ''}at{' '}
            {formatTime(today.firstIn, timezone)} · {formatMinutes(worked)} so far
          </Body>
        </View>
      );
    }
    case 'checked_out':
      return (
        <View style={styles.status}>
          <Text style={[styles.big, { color: colors.checkin }]}>Day complete</Text>
          <Body>
            {formatTime(today.firstIn, timezone)} – {formatTime(today.lastOut, timezone)} ·{' '}
            {formatMinutes(today.workedMinutes)}
          </Body>
        </View>
      );
  }
}

/**
 * A punch from the queue the server would not take. Shown until they have seen it:
 * it is somebody's pay, and it must not disappear without a word.
 */
function FailedPunch({
  entry,
  timezone,
  onAddReason,
  onDismiss,
}: {
  entry: QueuedPunch;
  timezone: string;
  onAddReason: () => void;
  onDismiss: () => void;
}) {
  const what = entry.direction === 'in' ? 'check-in' : 'check-out';
  const when = `${formatWorkDate(localDateOf(entry.punchedAt, timezone))} at ${formatTime(entry.punchedAt, timezone)}`;
  const needsReason = entry.failed?.code === 'LATE_REASON_REQUIRED';
  return (
    <Card>
      <Text style={styles.heading}>
        Your {what} on {when} was {needsReason ? 'not sent yet' : 'not recorded'}
      </Text>
      <Banner tone={needsReason ? 'warn' : 'error'}>{entry.failed?.message ?? ''}</Banner>
      {needsReason ? (
        <Button label="Add a reason and send" onPress={onAddReason} />
      ) : (
        <>
          <Body muted>Tell your manager, so they can correct the day.</Body>
          <Button label="OK" variant="secondary" onPress={onDismiss} />
        </>
      )}
    </Card>
  );
}

function didText(punch: Punch, timezone: string): string {
  const at = formatTime(punch.punchedAt, timezone);
  return punch.direction === 'in' ? `Checked in at ${at}.` : `Checked out at ${at}.`;
}

function successNote(
  punch: Punch,
  result: PunchResponse,
  timezone: string,
  rules: MyRules | null,
  auto: boolean,
): Note {
  const at = formatTime(punch.punchedAt, timezone);
  if (result.wifi) {
    const how = `on the office Wi-Fi (${result.wifi.network})`;
    return {
      tone: 'success',
      text: auto
        ? `Checked in automatically at ${at}, ${how}.`
        : `${punch.direction === 'in' ? 'Checked in' : 'Checked out'} at ${at}, ${how}.`,
    };
  }
  const did = auto ? `Checked in automatically at ${at}.` : didText(punch, timezone);
  if (result.queued) {
    return { tone: 'success', text: `${did} Saved. It will show on your day in a moment.` };
  }
  if (result.geofence.flagged && result.geofence.distance !== null) {
    const place = rules?.geofence.label ?? 'the office';
    return {
      tone: 'warn',
      text: `${did} You were ${result.geofence.distance} m from ${place}, outside the ${result.geofence.radius} m area, so your manager will see it marked.`,
    };
  }
  return { tone: 'success', text: did };
}

const styles = StyleSheet.create({
  header: { gap: space.xs },
  status: { gap: space.xs },
  big: { fontSize: 22, fontWeight: '700' },
  heading: { fontSize: 18, fontWeight: '700', color: colors.ink },
  urgent: { fontSize: 14, fontWeight: '700', color: colors.absent, textTransform: 'uppercase' },
  note: { gap: space.sm },
});
