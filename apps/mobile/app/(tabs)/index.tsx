import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, AppState, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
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
import { Banner, Body, Button, Card, Link, Loading, Screen, Small } from '../../src/ui/components';
import { Icon } from '../../src/ui/icons';
import { useShellNotices } from '../../src/ui/shell';
import { distanceMetres, useLiveFix } from '../../src/punch/useLiveFix';
import { formatMinutes, formatTime, formatWorkDate, localDateOf } from '../../src/ui/format';
import { LeaveTimeSheet, ReasonSheet } from '../../src/ui/sheets';
import { alpha, colors, fonts, radius, space } from '../../src/ui/theme';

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
  // The header's bell reads the same notices: one request for both (src/ui/shell.tsx).
  const shell = useShellNotices();
  const notices = { data: shell.notices, reload: shell.reloadNotices };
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
  const info = notices.data;
  const fence = rules.data?.geofence;
  const office =
    fence && fence.lat !== null && fence.lng !== null && rules.data?.requireLocationPunch !== false
      ? { lat: fence.lat, lng: fence.lng, radius: fence.radiusM, label: fence.label, strict: fence.strict }
      : null;

  return (
    <Screen onRefresh={refresh} refreshing={attendance.loading}>
      {session.kind === 'signedIn' && session.offline ? (
        <Banner tone="warn">You are offline. You can still check in: it is saved on this phone.</Banner>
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
          <Body muted>Tell your manager what time you left, so the day is counted correctly.</Body>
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
        <View style={styles.punchCard}>
          <DayHeader today={today} timezone={user.timezone} now={now} />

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
            <Small>
              Just recorded a punch. You can check out in {Math.ceil(cooldownMs / 1000)} s — this stops a
              double tap from ending your day by mistake.
            </Small>
          ) : null}

          {queue.pending.length > 0 ? (
            <View style={styles.note}>
              <View style={styles.pendingLine}>
                <View style={[styles.dot, { backgroundColor: colors.warnSoft }]} />
                <Small>
                  {queue.pending.length === 1
                    ? '1 punch saved on this phone'
                    : `${queue.pending.length} punches saved on this phone`}
                  , sending when you are back online.
                </Small>
              </View>
              <Button label="Send now" variant="secondary" onPress={() => void flush(user.id)} />
            </View>
          ) : null}
        </View>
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

      {rules.data && mode === 'phone' ? (
        <Body muted>
          {rules.data.requireLocationPunch === false
            ? 'One tap records your attendance — no camera, and no location check.'
            : 'One tap records your attendance — no camera. Your location is still checked against the office area.'}
        </Body>
      ) : null}
      {rules.data?.phoneWithCard && mode === 'phone' ? (
        <Body muted>No phone with you? Your ID card works too — have it scanned at the gate instead.</Body>
      ) : null}

      {office && mode === 'phone' ? <WhereYouAre office={office} /> : null}

      <Card title="Leave">
        <Body muted>Your employer decides. Nothing changes until they approve it.</Body>
        <Button label="Request leave" variant="danger" fit onPress={() => router.navigate('/leave')} />
      </Card>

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

/**
 * The top of the punch card, as the website's PunchCard writes it: a small label, one
 * big figure, one line under it.
 */
function DayHeader({ today, timezone, now }: { today: TodayState; timezone: string; now: number }) {
  switch (today.kind) {
    case 'not_started':
      return <Block eyebrow="Today" headline="Not started" detail="Your day begins when you check in." />;
    case 'leave':
      return <Block eyebrow="Today" headline="On leave" detail="Your leave was approved for today." />;
    case 'live': {
      const worked = (now - new Date(today.firstIn).getTime()) / 60_000;
      return (
        <Block
          eyebrow={today.overnight ? `Working since ${formatWorkDate(today.workDate)}` : 'Working since'}
          headline={formatTime(today.firstIn, timezone).toUpperCase()}
          detail={
            <View style={styles.pendingLine}>
              <View style={[styles.dot, { backgroundColor: colors.presentSoft }]} />
              <Text style={styles.blockDetail}>{formatMinutes(worked)} worked</Text>
            </View>
          }
        />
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

function Block({ eyebrow, headline, detail }: { eyebrow: string; headline: string; detail: ReactNode }) {
  return (
    <View style={styles.block}>
      <Text style={styles.blockEyebrow}>{eyebrow}</Text>
      <Text style={styles.blockHeadline}>{headline}</Text>
      {typeof detail === 'string' ? <Text style={styles.blockDetail}>{detail}</Text> : detail}
    </View>
  );
}

/**
 * One of the two square punch buttons. Both are always drawn, so nothing moves; the one
 * that can't be pressed now is white with its icon faded, as on the website.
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
  const fill = direction === 'in' ? colors.checkin : colors.checkout;
  const on = enabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !enabled, busy }}
      onPress={enabled && !busy ? onPress : undefined}
      style={({ pressed }) => [
        styles.tile,
        on
          ? { backgroundColor: fill, borderColor: alpha(fill, 0.55) }
          : { backgroundColor: colors.raised, borderColor: colors.line },
        pressed && enabled && { opacity: 0.88 },
      ]}
    >
      <View style={[styles.tileIcon, on && styles.tileIconOn]}>
        {busy ? (
          <ActivityIndicator color={colors.onFill} />
        ) : (
          <Icon name="live" size={34} strokeWidth={1.8} color={on ? colors.onFill : alpha(fill, 0.45)} />
        )}
      </View>
      <Text style={[styles.tileLabel, { color: on ? colors.onFill : colors.ink3 }]}>
        {busy ? 'Recording…' : label}
      </Text>
    </Pressable>
  );
}

/**
 * "Where you are": the office's allowed circle, the office in the middle and this phone
 * beside it, as the website's GeofenceCard draws it. Shown only while Live is open.
 */
function WhereYouAre({
  office,
}: {
  office: { lat: number; lng: number; radius: number; label: string | null; strict: boolean };
}) {
  const { fix, problem, allow } = useLiveFix(true);
  const distance = fix ? distanceMetres(fix, office) : null;
  const inside = distance !== null && distance <= office.radius;
  const RADIUS_PX = 56;
  const offset = distance === null ? 0 : Math.min(distance / office.radius, 1.6) * RADIUS_PX;
  const halo = fix ? Math.min((fix.accuracy / office.radius) * RADIUS_PX * 2, 150) : 0;

  return (
    <View style={styles.whereCard}>
      <View>
        <Text style={styles.whereTitle}>Where you are</Text>
        {office.label ? <Small>{office.label}</Small> : null}
      </View>
      <View style={styles.whereRow}>
        <View style={styles.map}>
          <View
            style={[
              styles.area,
              inside
                ? { borderColor: colors.present, backgroundColor: alpha(colors.presentSoft, 0.12) }
                : { borderColor: colors.line, backgroundColor: alpha(colors.weekoff, 0.12) },
            ]}
          />
          {distance !== null && halo > 0 ? (
            <View
              style={[
                styles.halo,
                {
                  width: halo,
                  height: halo,
                  borderRadius: halo / 2,
                  marginLeft: -halo / 2 + offset,
                  marginTop: -halo / 2,
                },
              ]}
            />
          ) : null}
          <View style={styles.officeDot} />
          {distance !== null ? (
            <View
              style={[
                styles.youDot,
                { backgroundColor: inside ? colors.present : colors.warn, marginLeft: -8 + offset },
              ]}
            />
          ) : null}
        </View>
        <View style={styles.whereText}>
          {distance === null ? (
            problem ? (
              <>
                <Text style={styles.whereNone}>No location</Text>
                <Small color={colors.warn}>
                  {problem === 'denied'
                    ? 'Allow location to see how far you are from the office.'
                    : 'Location is off on this phone. Turn it on to see how far you are.'}
                </Small>
                {problem === 'denied' ? (
                  <Link label="Allow location" onPress={() => void allow()} />
                ) : (
                  <Link label="Open settings" onPress={() => void Linking.openSettings()} />
                )}
              </>
            ) : (
              <>
                <Text style={styles.whereNone}>Locating…</Text>
                <Small>Waiting for a GPS fix. This can take a few seconds indoors.</Small>
              </>
            )
          ) : (
            <>
              <Text style={[styles.whereDistance, { color: inside ? colors.present : colors.warn }]}>
                {Math.round(distance)} m
              </Text>
              <Body muted>
                {inside
                  ? 'Inside the allowed area.'
                  : office.strict
                    ? `${Math.round(distance - office.radius)} m too far to punch.`
                    : `${Math.round(distance - office.radius)} m outside the area — a punch is recorded, and flagged for your employer.`}
              </Body>
              <Small>
                Allowed radius {office.radius} m{fix ? ` · accuracy ± ${Math.round(fix.accuracy)} m` : ''}
              </Small>
            </>
          )}
        </View>
      </View>
      {fix && fix.accuracy > office.radius ? (
        <Banner tone="warn">
          Your phone is only accurate to ± {Math.round(fix.accuracy)} m right now, which is wider than the{' '}
          {office.radius} m radius — step outside or near a window for a better fix.
        </Banner>
      ) : null}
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
  heading: { fontFamily: fonts.bodySemi, fontSize: 18, color: colors.ink },
  note: { gap: space.sm },
  punchCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.cardLine,
    padding: 20,
    gap: 20,
  },
  block: { gap: 4 },
  blockEyebrow: {
    fontFamily: fonts.body,
    fontSize: 14,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: colors.ink3,
  },
  blockHeadline: { fontFamily: fonts.bodySemi, fontSize: 40, lineHeight: 46, color: colors.ink },
  blockDetail: { fontFamily: fonts.body, fontSize: 17, color: colors.ink2 },
  pendingLine: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  dot: { width: 8, height: 8, borderRadius: 4 },
  tiles: { flexDirection: 'row', gap: space.md },
  tile: {
    flex: 1,
    height: 128,
    borderRadius: radius.lg,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
  },
  tileIcon: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  tileIconOn: { backgroundColor: 'rgba(255,255,255,0.10)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.28)' },
  tileLabel: { fontFamily: fonts.bodyBold, fontSize: 17, letterSpacing: 1, textTransform: 'uppercase' },
  noPunch: {
    height: 112,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.raised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  whereCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.cardLine,
    padding: 20,
    gap: space.lg,
  },
  whereTitle: { fontFamily: fonts.bodySemi, fontSize: 20, color: colors.brandInk },
  whereRow: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  map: { width: 150, height: 150 },
  area: {
    position: 'absolute',
    left: 19,
    top: 19,
    width: 112,
    height: 112,
    borderRadius: 56,
    borderWidth: 2,
  },
  halo: { position: 'absolute', left: '50%', top: '50%', backgroundColor: alpha(colors.brand, 0.12) },
  officeDot: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: 10,
    height: 10,
    marginLeft: -5,
    marginTop: -5,
    borderRadius: 5,
    backgroundColor: colors.brand,
  },
  youDot: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: 16,
    height: 16,
    marginTop: -8,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: colors.surface,
  },
  whereText: { flex: 1, gap: 4 },
  whereNone: { fontFamily: fonts.bodySemi, fontSize: 24, color: colors.ink2 },
  whereDistance: { fontFamily: fonts.bodySemi, fontSize: 38, lineHeight: 44 },
});
