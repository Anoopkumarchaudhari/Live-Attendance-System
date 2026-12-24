import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  Easing,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import type { WifiEvidence } from '@liveattendance/shared';
import { api } from '../../src/api/client';
import { ApiError, messageOf, NO_SERVER, shouldKeep } from '../../src/api/errors';
import { useFormError } from '../../src/api/recover';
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
  liveLoaded,
  punchMode,
  beforeNightCutoff,
  todayState,
  type AttendanceResponse,
  type MyRules,
  type TodayState,
} from '../../src/punch/today';
import { useOutbox, useOutboxDrain } from '../../src/punch/useOutbox';
import { offlineDay, readLastDay, saveLastDay } from '../../src/punch/lastDay';
import { loadAutoContext } from '../../src/auto/context';
import { askForNotifications, cancelCheckoutReminder, remindLateReason, scheduleCheckoutReminder } from '../../src/auto/notify';
import { syncAuto } from '../../src/auto/setup';
import { autoCheckInAllowed, isLateAt } from '../../src/auto/window';
import { currentWifi, onReconnected } from '../../src/wifi/currentWifi';
import { useAutoCheckIn } from '../../src/wifi/useAutoCheckIn';
import { useSession, useUser } from '../../src/session/SessionContext';
import { UpdateCard } from '../../src/update/UpdateViews';
import { Banner, Body, Button, Card, Group, Link, ListRow, Loading, Screen, Section, Small } from '../../src/ui/components';
import { BackgroundRow } from '../../src/ui/BackgroundRow';
import { DayRow } from '../../src/ui/DayRow';
import { Icon } from '../../src/ui/icons';
import { useShellNotices } from '../../src/ui/shell';
import { distanceMetres, useLiveFix } from '../../src/punch/useLiveFix';
import { formatLongDate, formatMinutes, formatTime, formatWorkDate, localDateOf } from '../../src/ui/format';
import { LeaveTimeSheet, ReasonSheet } from '../../src/ui/sheets';
import { alpha, colors, fonts, space } from '../../src/ui/theme';

type Note = {
  tone: 'error' | 'success' | 'warn' | 'info';
  text: string;
  action?: 'settings' | 'website';
  /** Gone by itself once this has happened: the punch was sent, or location is on again. */
  until?: 'sent' | 'located';
};

/** Longest wait for everything on Live: a weak GPS must not keep anyone from checking in. */
const OPEN_BY_MS = 6_000;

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
  // The header's bell reads the same notices: one request for both (src/ui/shell.tsx).
  const shell = useShellNotices();
  const notices = { data: shell.notices, reload: shell.reloadNotices };
  const queue = useOutbox(user.id);
  useOutboxDrain(user.id, queue.pending.length);

  const [busy, setBusy] = useState<'in' | 'out' | 'sheet' | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [sheetError, setSheetError] = useFormError();
  const [now, setNow] = useState(() => Date.now());
  // The day as last seen: drawn at once while the server is asked, and for a launch with
  // no signal (VIS-001). undefined: not read yet.
  const [lastDay, setLastDay] = useState<AttendanceResponse | null | undefined>(undefined);
  // And the rules as last seen, for the company's night cut-off.
  const [lastRules, setLastRules] = useState<MyRules | null>(null);
  useEffect(() => {
    void loadAutoContext().then((kept) => setLastRules(kept?.userId === user.id ? kept.rules : null));
    void readLastDay(user.id).then(setLastDay);
  }, [user.id]);
  useEffect(() => {
    if (attendance.data) void saveLastDay(user.id, attendance.data);
  }, [attendance.data, user.id]);
  const localToday = localDateOf(new Date(now).toISOString(), user.timezone);
  const offline = session.kind === 'signedIn' && session.offline;
  const lastNight = beforeNightCutoff(new Date(now), {
    timezone: user.timezone,
    nightCutoff: (rules.data ?? lastRules)?.nightCutoff,
  });
  const day =
    attendance.data ??
    (lastDay || (lastDay === null && (attendance.error || offline)) ? offlineDay(lastDay ?? null, localToday, user.timezone, lastNight) : null);

  // Held punches count as made: they are on the phone, waiting only for a late reason.
  const inLine = [...queue.pending, ...queue.held];
  const queued = inLine
    .sort((a, b) => a.punchedAt.localeCompare(b.punchedAt))
    .map((entry) => ({
    direction: entry.direction,
    punchedAt: entry.punchedAt,
    workDate: localDateOf(entry.punchedAt, user.timezone),
  }));
  const today: TodayState | null = day ? todayState(day, queued, lastNight) : null;
  const cooldownMs = today ? checkoutAvailableIn(today, now) : 0;
  const todayRow = day?.rows.find((row) => row.workDate === day.today);

  /*
   * A late arrival with no reason written (0047). The check-in is recorded; what is left is
   * to ask: at once and twice more when the company requires it, else only by a button.
   */
  const lateRow =
    attendance.data && todayRow?.isLate && todayRow.firstIn && !todayRow.lateReason && todayRow.dayStatus !== 'present'
      ? todayRow
      : null;
  const reasonRequired = rules.data?.lateReasonRequired === true;
  const lateOnPhone =
    rules.data && today?.kind === 'live' && today.onPhone && isLateAt(new Date(today.firstIn), rules.data)
      ? today.firstIn
      : null;
  const lateSince = reasonRequired ? (lateRow?.firstIn ?? lateOnPhone) : null;
  /** The day already asked about since the app came to the front. */
  const askedWhy = useRef<string | null>(null);
  useEffect(() => {
    if (!reasonRequired || !lateRow || askedWhy.current === lateRow.id || busy !== null || asking !== null) return;
    askedWhy.current = lateRow.id;
    setAsking({ kind: 'editLate', attendanceId: lateRow.id, text: '' });
  }, [reasonRequired, lateRow, busy, asking]);
  useEffect(() => {
    // Without the day from the server there is no knowing that it was written.
    if (rules.data && (attendance.data || lateSince)) void remindLateReason(lateSince);
  }, [rules.data !== null, attendance.data !== null, lateSince]);

  // A clock for "working 3h 10m", and every second while the check-out cooldown runs.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), cooldownMs > 0 ? 1_000 : 30_000);
    return () => clearInterval(timer);
  }, [cooldownMs > 0]);

  // A queued punch has just reached the server: show the day as the server has it.
  const sentBefore = useRef(queue.pending.length);
  useEffect(() => {
    if (queue.pending.length < sentBefore.current) void attendance.reload();
    if (queue.pending.length === 0 && sentBefore.current > 0) setNote((now) => (now?.until === 'sent' ? null : now));
    sentBefore.current = queue.pending.length;
  }, [queue.pending.length, attendance.reload]);

  const refresh = useCallback(() => {
    void attendance.reload();
    void rules.reload();
    void notices.reload();
    void flush(user.id);
  }, [attendance.reload, rules.reload, notices.reload, user.id]);

  function closeSheet() {
    if (asking?.kind === 'editLate') {
      askedWhy.current = asking.attendanceId;
      // They will be reminded, so the phone must be allowed to show it.
      if (reasonRequired) void askForNotifications();
    }
    setAsking(null);
    setSheetError(null);
  }

  function keptOnPhone(punch: Punch) {
    closeSheet();
    // So "A punch is not sent yet" can be shown if the phone stops Vision in the background.
    void askForNotifications();
    setNote({
      tone: 'success',
      text: `${didText(punch, user.timezone)} Saved on this phone; it sends when you have signal.`,
      until: 'sent',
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
      if (shouldKeep(err)) {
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
                  until: 'located',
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
    } catch (err) {
      // Whatever went wrong, the tap ends in words (a punch the full phone could not keep).
      setNote({ tone: 'error', text: messageOf(err) });
    } finally {
      setBusy(null);
    }
  }

  async function answerSheet(run: () => Promise<void>) {
    setBusy('sheet');
    setSheetError(null);
    try {
      await run();
    } catch (err) {
      setSheetError(messageOf(err));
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
          setNote({ tone: 'success', text: asking.text ? 'Your reason was changed.' : 'Your reason is saved.' });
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
      if (next !== 'active') return;
      askedWhy.current = null;
      refresh();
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

  const mode = rules.data ? punchMode(rules.data) : 'phone';
  const fence = rules.data?.geofence;
  const office =
    mode === 'phone' && fence && fence.lat !== null && fence.lng !== null && rules.data?.requireLocationPunch !== false
      ? { lat: fence.lat, lng: fence.lng, radius: fence.radiusM, label: fence.label, strict: fence.strict }
      : null;
  const live = useLiveFix(office !== null);

  // An error that is over does not stay on screen.
  useEffect(() => {
    if (live.problem === null) setNote((now) => (now?.until === 'located' ? null : now));
  }, [live.problem]);
  useEffect(
    () => (note?.text === NO_SERVER ? onReconnected(() => setNote(null)) : undefined),
    [note],
  );

  // The first time only: from then on the page stays, whatever is being read again.
  const loaded = liveLoaded(attendance, rules, { needed: office !== null, ...live });
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (loaded) setOpened(true);
  }, [loaded]);
  useEffect(() => {
    const timer = setTimeout(() => setOpened(true), OPEN_BY_MS);
    return () => clearTimeout(timer);
  }, []);
  // An automatic check-in has something to say or ask: show the page for it.
  const speaking = busy !== null || note !== null || asking !== null;
  if (!opened && !loaded && !speaking) return <Loading />;
  if (!day && attendance.loading) return <Loading />;

  const info = notices.data;
  // The two days before today, newest first (the list comes newest first).
  // Today first (marked Live while checked in), then the two days before it.
  const recent = [
    ...(todayRow ? [todayRow] : []),
    ...(day?.rows ?? []).filter((row) => row.workDate !== day?.today).slice(0, 2),
  ];

  return (
    <Screen onRefresh={refresh} refreshing={attendance.loading}>
      {offline && !(attendance.data && !attendance.error) ? (
        <Banner tone="warn">Offline · punches are saved on this phone</Banner>
      ) : null}
      {attendance.error && !attendance.data ? (
        <Banner tone="error">{messageOf(attendance.error)}</Banner>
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

      {info?.announcement ? (
        <Card title="Important notice">
          <Text style={styles.heading}>{info.announcement.title}</Text>
          <Body>{info.announcement.body}</Body>
          <Small>From {info.announcement.writtenBy}</Small>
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

      {today && day ? (
        <View style={styles.punchCard}>
          <Text style={styles.dateLine}>{formatLongDate(day.today)}</Text>
          <DayHeader today={today} timezone={user.timezone} now={now} fullDay={rules.data?.minFullDayMinutes ?? null} />

          {mode === 'scan_only' ? (
            <Banner tone="info">Check in and out by scanning your card at the gate</Banner>
          ) : mode === 'face' ? (
            <>
              <Banner tone="info">Face check-in is on the website for now</Banner>
              <Button label="Open the website" onPress={() => void Linking.openURL(WEB_URL)} />
            </>
          ) : today.kind === 'leave' ? (
            <View style={styles.noPunch}>
              <Body muted>No punch needed today</Body>
            </View>
          ) : (
            <View style={styles.tiles}>
              <PunchTile
                direction="in"
                label="Check in"
                enabled={today.kind === 'not_started' && busy === null}
                busy={busy === 'in'}
                onPress={() => void punch('in')}
              />
              <PunchTile
                direction="out"
                label="Check out"
                enabled={today.kind === 'live' && cooldownMs <= 0 && busy === null}
                busy={busy === 'out'}
                onPress={confirmCheckOut}
              />
            </View>
          )}

          {today.kind === 'live' && cooldownMs > 0 ? (
            <Small>Check out in {Math.ceil(cooldownMs / 1000)} s</Small>
          ) : null}

          {queue.pending.length > 0 ? (
            <View style={styles.note}>
              <View style={styles.pendingLine}>
                <View style={[styles.dot, { backgroundColor: colors.warnSoft }]} />
                <Small>
                  {queue.pending.length === 1 ? '1 punch waiting to send' : `${queue.pending.length} punches waiting to send`}
                </Small>
              </View>
              <Button label="Send now" variant="secondary" onPress={() => void flush(user.id)} />
              <BackgroundRow last />
            </View>
          ) : null}
        </View>
      ) : null}

      {lateRow ? (
        <Card title="You are late today">
          <Button
            label={reasonRequired ? 'Write reason' : 'Write reason (optional)'}
            variant={reasonRequired ? 'primary' : 'secondary'}
            onPress={() => setAsking({ kind: 'editLate', attendanceId: lateRow.id, text: '' })}
          />
        </Card>
      ) : null}

      {todayRow?.lateReason ? (
        <Card title="Your reason for being late">
          <Body>{todayRow.lateReason.text}</Body>
          {todayRow.lateReason.editable ? (
            <Button
              label="Change reason"
              variant="secondary"
              fit
              onPress={() =>
                todayRow.lateReason &&
                setAsking({ kind: 'editLate', attendanceId: todayRow.id, text: todayRow.lateReason.text })
              }
            />
          ) : null}
        </Card>
      ) : null}

      {office ? <WhereYouAre office={office} live={live} /> : null}

      <Group>
        <ListRow label="Request leave" icon="leave" onPress={() => router.navigate('/leave')} last />
      </Group>

      {recent.length > 0 ? (
        <>
          <Section>Recent</Section>
          <View style={styles.recent}>
            {recent.map((row, index) => (
              <DayRow key={row.id} row={row} today={day?.today ?? ''} timezone={user.timezone} last={index === recent.length - 1} />
            ))}
          </View>
        </>
      ) : null}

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
        title={asking?.kind === 'editLate' && !asking.text ? 'Why were you late?' : 'Change your reason'}
        text={
          asking?.kind === 'editLate' && !asking.text
            ? 'Your check-in is saved.'
            : 'You can change it until the end of today.'
        }
        submitLabel="Save"
        initial={asking?.kind === 'editLate' ? asking.text : ''}
        busy={busy === 'sheet'}
        error={sheetError}
        onCancel={closeSheet}
        onSubmit={submitReason}
      />
      <LeaveTimeSheet
        visible={asking?.kind === 'leftAt'}
        // Offline there is no attendance yet; an empty date made the hidden sheet crash the app.
        workDate={
          asking?.kind === 'leftAt'
            ? asking.ask.workDate
            : (attendance.data?.today ?? localDateOf(new Date().toISOString(), user.timezone))
        }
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

/**
 * The top of the punch card, as the website's PunchCard writes it: a small label, one
 * big figure, one line under it.
 */
function DayHeader({
  today,
  timezone,
  now,
  fullDay,
}: {
  today: TodayState;
  timezone: string;
  now: number;
  fullDay: number | null;
}) {
  switch (today.kind) {
    case 'not_started':
      return <Block eyebrow="Today" headline="Not started" />;
    case 'leave':
      return <Block eyebrow="Today" headline="On leave" />;
    case 'live': {
      const worked = (now - new Date(today.firstIn).getTime()) / 60_000;
      return (
        <>
          <Block
            eyebrow={today.overnight ? `Working since ${formatWorkDate(today.workDate)}` : 'Working since'}
            headline={formatTime(today.firstIn, timezone).toUpperCase()}
            detail={
              <View style={styles.workedPill}>
                <View style={[styles.dot, { backgroundColor: colors.present }]} />
                <Text style={styles.workedText}>{formatMinutes(worked)}</Text>
              </View>
            }
          />
          {fullDay ? <DayProgress worked={worked} fullDay={fullDay} /> : null}
        </>
      );
    }
    case 'checked_out':
      return (
        <Block
          eyebrow="Day complete"
          headline={formatMinutes(today.workedMinutes)}
          detail={`${formatTime(today.firstIn, timezone).toUpperCase()} → ${formatTime(today.lastOut, timezone).toUpperCase()}`}
        />
      );
  }
}

/** How far through a full day: a bar, the time against the full day, and the percentage. */
function DayProgress({ worked, fullDay }: { worked: number; fullDay: number }) {
  const percent = Math.max(0, Math.round((worked / fullDay) * 100));
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Full day"
      accessibilityValue={{ min: 0, max: 100, now: Math.min(percent, 100), text: `${percent}%` }}
      style={styles.progress}
    >
      <View style={styles.progressTrack}>
        <View style={[styles.progressFill, { width: `${Math.min(percent, 100)}%` }]} />
      </View>
      <View style={styles.progressLine}>
        <Text style={styles.progressText}>
          {formatMinutes(worked)} of {formatMinutes(fullDay)}
        </Text>
        <Text style={styles.progressPercent}>{percent}%</Text>
      </View>
    </View>
  );
}

function Block({ eyebrow, headline, detail }: { eyebrow: string; headline: string; detail?: ReactNode }) {
  return (
    <View style={styles.block}>
      <View>
        <Text style={styles.blockEyebrow}>{eyebrow}</Text>
        <Text style={styles.blockHeadline}>{headline}</Text>
      </View>
      {typeof detail === 'string' ? <Text style={styles.blockDetail}>{detail}</Text> : (detail ?? null)}
    </View>
  );
}

/**
 * One of the two punch buttons: Check in green, Check out red. Both are always drawn, so
 * nothing moves; the one that can't be pressed now is a flat cream tile (VIS-022). The
 * one to press breathes: a soft ring pulses round its icon, unless the phone asks for
 * less motion.
 */
function PunchTile({
  direction,
  label,
  enabled,
  busy,
  onPress,
}: {
  direction: 'in' | 'out';
  label: string;
  enabled: boolean;
  busy: boolean;
  onPress: () => void;
}) {
  const fill = direction === 'in' ? colors.present : colors.absent;
  const on = enabled || busy;
  const pulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!enabled || busy) return;
    let loop: Animated.CompositeAnimation | null = null;
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (!alive || reduce) return;
      loop = Animated.loop(
        Animated.timing(pulse, { toValue: 1, duration: 1600, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      );
      loop.start();
    });
    return () => {
      alive = false;
      loop?.stop();
      pulse.setValue(0);
    };
  }, [enabled, busy, pulse]);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !enabled, busy }}
      onPress={enabled && !busy ? onPress : undefined}
      style={({ pressed }) => [
        styles.tile,
        on ? { backgroundColor: fill, borderColor: fill } : { backgroundColor: colors.inert, borderColor: colors.cardLine },
        pressed && enabled && { opacity: 0.88 },
      ]}
    >
      <View style={styles.tileIcon}>
        {enabled && !busy ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.tilePulse,
              {
                opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.55, 0] }),
                transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.9] }) }],
              },
            ]}
          />
        ) : null}
        {busy ? (
          <ActivityIndicator color={colors.onFill} />
        ) : (
          <Icon name="live" size={26} strokeWidth={2} color={on ? colors.onFill : colors.ink3} />
        )}
      </View>
      <Text style={[styles.tileLabel, { color: on ? colors.onFill : colors.ink3 }]}>{busy ? 'Recording…' : label}</Text>
    </Pressable>
  );
}

/**
 * Where you are against the office's allowed circle, in one row: a small dial, the
 * distance, and one line. Shown only while Live is open.
 */
function WhereYouAre({
  office,
  live: { fix, problem, allow },
}: {
  office: { lat: number; lng: number; radius: number; label: string | null; strict: boolean };
  live: ReturnType<typeof useLiveFix>;
}) {
  const distance = fix ? distanceMetres(fix, office) : null;
  const inside = distance !== null && distance <= office.radius;
  const tone = distance === null ? colors.ink2 : inside ? colors.present : colors.warn;
  const DIAL = 48;
  const offset = distance === null ? 0 : Math.min(distance / office.radius, 1.4) * (DIAL / 2 - 6);
  const accuracy = fix ? ` · ±${Math.round(fix.accuracy)} m` : '';

  return (
    <View style={styles.whereCard} accessibilityLabel="Where you are">
      <View
        style={[
          styles.dial,
          { borderColor: inside ? colors.present : colors.line, backgroundColor: alpha(inside ? colors.presentSoft : colors.weekoff, 0.14) },
        ]}
      >
        <View style={styles.officeDot} />
        {distance !== null ? <View style={[styles.youDot, { backgroundColor: tone, marginLeft: -5 - offset }]} /> : null}
      </View>
      <View style={styles.whereText}>
        {distance === null ? (
          problem ? (
            <>
              <Text style={[styles.whereDistance, { color: colors.ink2 }]}>No location</Text>
              {problem === 'denied' ? (
                <Link label="Allow location" onPress={() => void allow()} />
              ) : (
                <Link label="Turn on location" onPress={() => void Linking.openSettings()} />
              )}
            </>
          ) : (
            <View style={styles.pendingLine}>
              <ActivityIndicator color={colors.brand} />
              <Text style={[styles.whereDistance, { color: colors.ink2 }]}>Locating…</Text>
            </View>
          )
        ) : (
          <>
            <Text style={[styles.whereDistance, { color: tone }]}>{Math.round(distance)} m</Text>
            <Text style={styles.whereLine}>
              {inside
                ? `Inside the office area${accuracy}`
                : `${Math.round(distance - office.radius)} m outside${office.strict ? ' · too far to punch' : ''}${accuracy}`}
            </Text>
          </>
        )}
      </View>
    </View>
  );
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
          <Button label="OK" variant="neutral" onPress={onDismiss} />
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
  heading: { fontFamily: fonts.bodySemi, fontSize: 18, color: colors.ink },
  note: { gap: space.sm },
  punchCard: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.cardLine,
    padding: 14,
    gap: 12,
  },
  block: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: space.sm },
  blockEyebrow: {
    fontFamily: fonts.bodySemi,
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: colors.brandInk,
  },
  blockHeadline: { fontFamily: fonts.bodyBold, fontSize: 40, lineHeight: 46, letterSpacing: -1, color: colors.ink },
  blockDetail: { fontFamily: fonts.body, fontSize: 15, color: colors.ink2, marginBottom: 6 },
  workedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 28,
    paddingHorizontal: 10,
    borderRadius: 14,
    marginBottom: 6,
    backgroundColor: alpha(colors.presentSoft, 0.16),
  },
  workedText: { fontFamily: fonts.bodySemi, fontSize: 14, color: colors.present },
  progress: { gap: 6 },
  progressTrack: { height: 8, borderRadius: 4, backgroundColor: colors.cardLine, overflow: 'hidden' },
  progressFill: { height: 8, borderRadius: 4, backgroundColor: colors.present },
  progressLine: { flexDirection: 'row', justifyContent: 'space-between' },
  progressText: { fontFamily: fonts.body, fontSize: 13, lineHeight: 18, color: colors.ink2 },
  progressPercent: { fontFamily: fonts.bodySemi, fontSize: 13, lineHeight: 18, color: colors.present },
  pendingLine: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  dot: { width: 8, height: 8, borderRadius: 4 },
  dateLine: { fontFamily: fonts.bodySemi, fontSize: 14, color: colors.ink2, marginBottom: -6 },
  recent: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.cardLine,
    overflow: 'hidden',
  },
  tiles: { flexDirection: 'row', gap: 10 },
  tile: {
    flex: 1,
    height: 92,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
  },
  tileIcon: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  tilePulse: {
    position: 'absolute',
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.onFill,
  },
  tileLabel: { fontFamily: fonts.bodyBold, fontSize: 17, letterSpacing: -0.2 },
  noPunch: {
    height: 92,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.raised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  whereCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.cardLine,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  dial: { width: 48, height: 48, borderRadius: 24, borderWidth: 2 },
  officeDot: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: 8,
    height: 8,
    marginLeft: -4,
    marginTop: -4,
    borderRadius: 4,
    backgroundColor: colors.nav,
  },
  youDot: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: 10,
    height: 10,
    marginTop: -5,
    borderRadius: 5,
    borderWidth: 2,
    borderColor: colors.surface,
  },
  whereText: { flex: 1, gap: 2 },
  whereDistance: { fontFamily: fonts.bodyBold, fontSize: 22, lineHeight: 28 },
  whereLine: { fontFamily: fonts.body, fontSize: 13, lineHeight: 18, color: colors.ink2 },
});
