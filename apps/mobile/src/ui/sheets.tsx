import { useEffect, useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, StyleSheet, Text, View } from 'react-native';
import { LateReasonText } from '@liveattendance/shared';
import { Banner, Body, Button, Field, Title } from './components';
import { formatTime, formatWorkDate, localDateOf } from './format';
import { colors, fonts, radius, space } from './theme';

/** A panel that slides up from the bottom, over a dimmed screen. */
export function Sheet({
  visible,
  onClose,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      {/* The sheet rises above the keyboard, so its reason box stays in sight. */}
      <KeyboardAvoidingView behavior="padding" style={styles.backdrop}>
        <View style={styles.sheet}>{children}</View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/**
 * The late-reason question: at check-in when the server asks for one, and to change
 * the one given today. Checked with the server's own rule (LateReasonText) first, so a
 * too-short answer is explained here rather than after a round trip.
 */
export function ReasonSheet({
  visible,
  title,
  text,
  submitLabel,
  initial = '',
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  visible: boolean;
  title: string;
  text: string;
  submitLabel: string;
  initial?: string;
  busy: boolean;
  /** A refusal from the server, shown under the field. */
  error?: string | null;
  onCancel: () => void;
  onSubmit: (reason: string) => void;
}) {
  const [reason, setReason] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);

  // A fresh start each time it opens, from what they wrote before if anything.
  useEffect(() => {
    if (visible) {
      setReason(initial);
      setProblem(null);
    }
  }, [visible, initial]);

  function submit() {
    const parsed = LateReasonText.safeParse(reason);
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? 'Say why in a few words.');
      return;
    }
    setProblem(null);
    onSubmit(parsed.data);
  }

  const shown = problem ?? error ?? null;
  return (
    <Sheet visible={visible} onClose={onCancel}>
      <Title>{title}</Title>
      <Body>{text}</Body>
      <Field
        label="Reason"
        value={reason}
        onChangeText={setReason}
        placeholder="For example: bus was late"
        multiline
        maxLength={500}
      />
      {shown ? <Banner tone="error">{shown}</Banner> : null}
      <Button label={submitLabel} tall busy={busy} onPress={submit} />
      <Button label="Cancel" variant="neutral" onPress={onCancel} />
    </Sheet>
  );
}

const QUARTER_HOUR = 15 * 60_000;

/**
 * "What time did you leave?" for a day with no check-out.
 *
 * A time is chosen with buttons rather than typed: no keyboard, no 12/24-hour confusion,
 * and it can only land between the check-in and now, the range the server accepts. It
 * moves an instant, so a shift past midnight just shows the next day's date.
 */
export function LeaveTimeSheet({
  visible,
  workDate,
  firstIn,
  timezone,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  visible: boolean;
  workDate: string;
  firstIn: string | null;
  timezone: string;
  busy: boolean;
  error?: string | null;
  onCancel: () => void;
  onSubmit: (lastOut: string, note: string) => void;
}) {
  const earliest = firstIn ? new Date(firstIn).getTime() + QUARTER_HOUR : null;
  const start = () => {
    const nine = (earliest ?? Date.now()) + 9 * 60 * 60_000 - QUARTER_HOUR;
    const pick = Math.min(nine, Date.now());
    return Math.floor(pick / QUARTER_HOUR) * QUARTER_HOUR;
  };
  const [at, setAt] = useState(start);
  const [note, setNote] = useState('');

  useEffect(() => {
    if (visible) {
      setAt(start());
      setNote('');
    }
    // `start` reads only the props listed.
  }, [visible, firstIn]);

  function move(ms: number) {
    let next = at + ms;
    next = Math.min(next, Date.now());
    if (earliest !== null) next = Math.max(next, earliest);
    setAt(next);
  }

  const iso = new Date(at).toISOString();
  const day = localDateOf(iso, timezone);
  return (
    <Sheet visible={visible} onClose={onCancel}>
      <Title>What time did you leave?</Title>
      <Body>
        You did not check out on {formatWorkDate(workDate)}
        {firstIn ? ` (you checked in at ${formatTime(firstIn, timezone)})` : ''}. Your manager
        will see the time you choose.
      </Body>
      <View style={styles.clock}>
        <Text style={styles.time}>{formatTime(iso, timezone)}</Text>
        {day !== workDate ? <Body muted>{formatWorkDate(day)}</Body> : null}
      </View>
      <View style={styles.steps}>
        <Step label="−1 h" onPress={() => move(-60 * 60_000)} />
        <Step label="−15 m" onPress={() => move(-QUARTER_HOUR)} />
        <Step label="+15 m" onPress={() => move(QUARTER_HOUR)} />
        <Step label="+1 h" onPress={() => move(60 * 60_000)} />
      </View>
      <Field
        label="Note (optional)"
        value={note}
        onChangeText={setNote}
        placeholder="For example: forgot to check out"
        maxLength={300}
      />
      {error ? <Banner tone="error">{error}</Banner> : null}
      <Button label="Send to my manager" busy={busy} onPress={() => onSubmit(iso, note.trim())} />
      <Button label="Cancel" variant="neutral" onPress={onCancel} />
    </Sheet>
  );
}

function Step({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <View style={styles.step}>
      <Button label={label} variant="secondary" onPress={onPress} />
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    padding: space.lg,
    gap: space.md,
  },
  clock: { alignItems: 'center', gap: space.xs },
  time: { fontSize: 36, fontFamily: fonts.bodyBold, color: colors.ink },
  steps: { flexDirection: 'row', gap: space.sm },
  step: { flex: 1 },
});
