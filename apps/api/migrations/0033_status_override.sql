-- 0033_status_override.sql — the owner correcting what a day COUNTS as
--
-- WHAT THIS IS FOR
--
-- Somebody arrives at 13:50 because they spent the morning at a client's site. The rules
-- do what rules do — after the cutoff, so the day is an absence — and the owner, who sent
-- them there, knows it should be paid in full. Or the other way round: the phone says
-- Present, and the owner knows the person left after an hour. Or nobody punched at all,
-- and it was a day of leave that was agreed in a corridor and never filed.
--
-- The console used to offer one tool for all of these: move the check-in time. That is
-- the wrong tool. It makes the owner invent a 09:00 arrival that never happened in order
-- to get the status they wanted, so the record says something false about WHEN in order
-- to say something true about WHETHER. This lets them state the conclusion directly —
-- present, half day, absent, or leave (paid or unpaid) — with a reason, and leaves the
-- times alone.
--
-- WHY IT IS COLUMNS AND NOT JUST A WRITE TO `day_status`
--
-- day_status is DERIVED. The drain re-judges a day from its punches every time one lands
-- (offline/intents.ts), and a time correction or a review-queue answer re-judges it too.
-- An owner who corrects somebody to present at 14:00 would watch it flip back to an
-- absence when they checked out at 18:00 — the "it looks like it worked" failure the
-- time-correction route already had to be fixed for once.
--
-- So the correction is a FACT ABOUT THE DAY that derivation reads, exactly as it reads
-- an approved leave: `deriveDayStatus` is handed `statusOverride`, and that is the
-- answer whatever the clock says. A holiday and a week-off still outrank it, for the
-- reason they outrank punches: they are the calendar, not a judgement about a person.
--
-- WHY NOT THE edit_* COLUMNS
--
-- Those describe a change to a TIME, and every screen that renders them formats the old
-- and new values as instants. They are also one slot: accepting a claimed check-out
-- afterwards overwrites them, which would leave a day standing on an owner's say-so with
-- nothing on the row saying whose, or why.
--
-- WHY LEAVE CARRIES ITS OWN TYPE
--
-- Only PAID leave earns a day, and until now the only place that said which kind a leave
-- day was is the leave_requests row that produced it. A day corrected to leave has no
-- request — nobody asked, the owner is recording what happened — so the type has to live
-- with the correction. Inventing an approved request instead would put words in the
-- employee's mouth ("requested leave on the 9th") and would collide with
-- no_overlapping_leave the moment a real request covered the same date.

BEGIN;

ALTER TABLE attendance
  -- What the owner says the day counts as. NULL on every day nobody has corrected, which
  -- is nearly all of them.
  ADD COLUMN status_override            day_status,
  -- Paid or unpaid, when — and only when — the correction is to leave.
  ADD COLUMN status_override_leave_type leave_type,
  -- What the day said the moment before it was corrected, so the row can show what
  -- changed and not only what it changed to.
  ADD COLUMN status_override_from       day_status,
  -- Required by the route, permanent, and shown to the employee on their own history.
  ADD COLUMN status_override_reason     text,
  ADD COLUMN status_override_by         uuid REFERENCES users(id),
  ADD COLUMN status_override_at         timestamptz,

  -- Set together or not at all: a standing nobody signed is exactly what this must not
  -- be able to produce.
  ADD CONSTRAINT status_override_is_whole CHECK (
    (status_override IS NULL AND status_override_from IS NULL
       AND status_override_reason IS NULL AND status_override_by IS NULL
       AND status_override_at IS NULL)
    OR (status_override IS NOT NULL AND status_override_from IS NOT NULL
       AND status_override_reason IS NOT NULL AND status_override_by IS NOT NULL
       AND status_override_at IS NOT NULL)
  ),

  -- THE FOUR THINGS AN OWNER CAN SAY ABOUT A PERSON'S DAY. Not 'weekend' and not
  -- 'holiday': those are facts about the calendar, set for everybody at once on the
  -- Rules and Holidays screens, and a per-person override of one would be a way to give
  -- a single employee a different working week by accident.
  ADD CONSTRAINT status_override_is_a_choice CHECK (
    status_override IS NULL
    OR status_override IN ('present', 'half_day', 'absent', 'leave')
  ),

  -- A leave correction always says which kind, and nothing else ever does. 'sick' is a
  -- thing an employee asks for, not one of the two answers payroll needs from an owner.
  ADD CONSTRAINT status_override_leave_is_typed CHECK (
    (status_override = 'leave' AND status_override_leave_type IN ('paid', 'unpaid'))
    OR (status_override IS DISTINCT FROM 'leave' AND status_override_leave_type IS NULL)
  );

-- No new policy and no new grant. The correction is an UPDATE of attendance, so it is
-- already behind edit_recent_only (0025): the owner, and only inside the correction
-- window.

COMMIT;
