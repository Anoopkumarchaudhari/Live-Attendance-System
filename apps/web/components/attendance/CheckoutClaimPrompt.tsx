'use client';

import { useState } from 'react';
import { useAlert } from '../ui/AlertDialog';
import { authedFetch, formatTime } from '../../lib/useApi';
// 12-hour for anything displayed — see the note in ReviewQueue.
import { formatDate, instantFromLocalTime, weekdayName } from '../../lib/dates';

/**
 * "WHAT TIME DID YOU LEAVE?" — the employee's half of the unfinished day.
 *
 * This is the piece that makes the whole feature honest. An owner looking at a day with
 * no check-out cannot tell whether somebody worked until 01:00 or left at 18:00 and
 * forgot the button — but the person whose day it was knows exactly, and until now there
 * was no way for them to say. Their record was decided by somebody guessing on their
 * behalf, or not decided at all.
 *
 * IT IS A CLAIM, AND IT SAYS SO. Nothing here changes an hour or a status: the time goes
 * to the owner to accept or reject. That asymmetry is deliberate and is stated on the
 * form, because a box that silently did nothing would be worse than no box — somebody
 * would type their evening into it and assume they had been paid for it.
 *
 * IT APPEARS ONLY WHEN ASKED. There is no way to volunteer a leaving time for a day
 * nobody queried; the owner opens the question and this is where the answer lands.
 */
export function CheckoutClaimPrompt({
  attendanceId,
  workDate,
  firstIn,
  timezone,
  onSaved,
}: {
  attendanceId: string;
  workDate: string;
  firstIn: string | null;
  timezone: string;
  onSaved: () => void;
}) {
  const [time, setTime] = useState('');
  const [nextDay, setNextDay] = useState(false);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!time) return;
    setSaving(true);
    await alert.run(async () => {
      const date = nextDay ? nextIsoDate(workDate) : workDate;
      await authedFetch(`/me/attendance/${attendanceId}/checkout-claim`, {
        method: 'POST',
        body: {
          lastOut: instantFromLocalTime(date, time, timezone),
          ...(note.trim() ? { note: note.trim() } : {}),
        },
      });
      onSaved();
      alert.show({
        tone: 'success',
        title: 'Sent to your employer',
        message: 'They will accept it or come back to you. Your day is unchanged until they do.',
      });
    });
    setSaving(false);
  };

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="rounded-card border border-warn/40 bg-warn-soft/12 p-4"
    >
      <p className="font-display text-body font-bold uppercase tracking-[0.08em] text-warn">
        What time did you leave?
      </p>
      <p className="mt-1 text-body text-ink2">
        <span className="tnum">
          {formatDate(workDate)} {weekdayName(workDate)}
        </span>{' '}
        has no check-out
        {firstIn ? (
          <>
            {' '}
            — you checked in at <span className="tnum">{formatTime(firstIn, timezone)}</span>
          </>
        ) : null}
        . Your employer has asked when you finished.
      </p>

      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="block text-label font-medium text-ink2">I left at</span>
          <input
            type="time"
            value={time}
            onChange={(event) => setTime(event.target.value)}
            required
            className="mt-1.5 h-11 w-36 border border-line bg-raised px-3 text-body text-ink"
          />
        </label>

        {/*
          The case this exists for is a shift that ran past midnight, and past midnight
          the time belongs to the next date while the day belongs to this one. A checkbox
          rather than a date field: one tap, and it is obvious which way round it goes.
        */}
        <label className="flex items-center gap-2 pb-2 text-body">
          <input
            type="checkbox"
            checked={nextDay}
            onChange={(event) => setNextDay(event.target.checked)}
          />
          <span>
            After midnight
            <span className="block text-label text-ink3">on {formatDate(nextIsoDate(workDate))}</span>
          </span>
        </label>
      </div>

      <label className="mt-3 block">
        <span className="block text-label font-medium text-ink2">
          Anything to add <span className="font-normal text-ink3">(optional)</span>
        </span>
        <input
          type="text"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          maxLength={300}
          placeholder="Stayed to finish the stock count"
          className="mt-1.5 h-11 w-full border border-line bg-raised px-3 text-body text-ink"
        />
      </label>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="submit" disabled={saving || !time} className="btn btn-primary btn-sm">
          {saving ? 'Sending…' : 'Send to my employer'}
        </button>
        {/*
          SAID PLAINLY, beside the button rather than in fine print underneath. Somebody
          typing their evening into a box is entitled to know before they press it that
          this is a request and not a correction.
        */}
        <span className="text-label text-ink3">
          They decide. Nothing changes until they accept it.
        </span>
      </div>
    </form>
  );
}

/** The calendar day after this one. UTC arithmetic — a date is not an instant. */
function nextIsoDate(date: string): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + 1);
  return at.toISOString().slice(0, 10);
}
