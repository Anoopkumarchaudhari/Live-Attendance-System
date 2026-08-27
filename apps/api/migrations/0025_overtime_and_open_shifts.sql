-- 0025_overtime_and_open_shifts.sql — night shifts, forgotten check-outs, overtime
--
-- WHAT THIS IS FOR
--
-- Two situations that produce IDENTICAL DATA and mean opposite things:
--
--   1. Somebody worked until 01:00 and their day ran past midnight.
--   2. Somebody left at 18:00 and forgot to press CHECK OUT.
--
-- Both are a day with a check-in and no check-out. Nothing in the punch log can tell
-- them apart, and any system that GUESSES will either steal hours from an honest
-- worker or pay for a shift nobody worked. So nothing here guesses. The design is:
--
--   * Shrink the ambiguous set. A shift that genuinely runs past midnight now attaches
--     to the day it STARTED (night_cutoff), so the person can simply press CHECK OUT at
--     01:00 and the record is complete. That was previously impossible — the app looked
--     at the new calendar day, found no check-in, and offered CHECK IN instead.
--   * Park the rest safely. A shift still open at the cut-off is closed automatically at
--     a NORMAL DAY's length: the employee keeps their full attendance day (they are not
--     punished for forgetting) and earns ZERO overtime (the company does not pay for a
--     night nobody confirmed). `review_reason` records that a person still has to say
--     which of the two it was.
--   * Ask a human for the rest. `resolved_at` / `resolved_by` are how that question gets
--     answered, and `checkout_claims` is how the question reaches the one person who
--     actually knows: the employee.
--
-- WHY OVERTIME IS NOT A day_status
--
-- Payroll counts DAYS (§5.5) — present, half, leave, week-off, holiday — and a sixth
-- status would have to be threaded through every count, chart and payslip in the
-- product to mean "a present day, but more so". `overtime_minutes` sits BESIDE the
-- status instead: the day is still Present, and the extra minutes are a separate
-- number that nothing existing has to learn about.
--
-- NOTHING HERE PAYS ANYBODY. `overtime_minutes` and `overtime_approved` are recorded
-- and displayed; no salary or payslip code reads them yet. Turning approved minutes
-- into money needs an hourly rate, which this product does not have (salary is monthly
-- and divided by days), and that is a decision of its own.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. The rules — five settings, each with a default that is safe on its own
-- ---------------------------------------------------------------------------
ALTER TABLE attendance_rules
  -- HOW LATE A SHIFT MAY RUN BEFORE A NEW DAY BEGINS.
  --
  -- A check-out earlier than this, from somebody whose shift is still open, belongs to
  -- YESTERDAY. 04:00 by default: it covers work to 02:00-03:00 with room to spare, and
  -- anybody first punching in after 04:00 is starting a genuine new day rather than
  -- ending an old one. Owner-settable, because "how late does anyone here work" is a
  -- fact about the business and not something a default can know.
  ADD COLUMN night_cutoff time NOT NULL DEFAULT '04:00',

  -- MINUTES AFTER WHICH THE DAY IS OVERTIME.
  --
  -- Kept separate from min_full_day_minutes rather than reusing it, because the two
  -- answer different questions: that one decides whether somebody gets a FULL DAY's pay,
  -- and this decides whether they get MORE than one.
  --
  -- 510 — A FULL DAY PLUS HALF AN HOUR — AND THE GRACE IS THE WHOLE POINT OF THE NUMBER.
  -- Set to a flat 480 it is technically "anything past a full day", and in practice it
  -- means a person who stayed four minutes to finish a sentence has earned four minutes
  -- of overtime, which lands their day in the owner's approval queue. Every day. For
  -- everybody. A queue that fills with three-minute overruns is a queue somebody stops
  -- reading, and then the days that genuinely needed looking at go unread with it.
  -- Overtime should mean a meaningfully longer day, not a bus that came late.
  ADD COLUMN overtime_after_minutes integer NOT NULL DEFAULT 510
    CHECK (overtime_after_minutes BETWEEN 0 AND 1440),

  -- THE CEILING, AND IT IS THE MAIN GUARD AGAINST A FORGOTTEN PUNCH.
  --
  -- A missed check-out that somehow reaches derivation with a real 14-hour span must not
  -- be able to produce a 14-hour bill. Four hours is a working evening; anything past it
  -- is a data-entry question rather than a payroll one, and is exactly what the review
  -- queue exists to ask about.
  ADD COLUMN overtime_cap_minutes integer NOT NULL DEFAULT 240
    CHECK (overtime_cap_minutes BETWEEN 0 AND 1440),

  -- WHETHER OVERTIME IS A FACT OR A PROPOSAL.
  --
  -- On (the default) every overtime day waits for the owner before it counts as
  -- approved. Off, the minutes stand on their own. This is a business decision rather
  -- than a technical one, which is why it is a switch: a five-person workshop where the
  -- owner watched everybody leave does not need a queue.
  ADD COLUMN overtime_needs_approval boolean NOT NULL DEFAULT true,

  -- HOW LONG AFTER A FULL DAY THE "still at work?" NUDGE IS SENT.
  --
  -- The cheapest fix in the whole feature: most people who forget to check out will do
  -- it the moment they are asked, and a check-out at 18:30 is a day with no ambiguity in
  -- it at all. 0 disables the nudge.
  ADD COLUMN checkout_reminder_minutes integer NOT NULL DEFAULT 30
    CHECK (checkout_reminder_minutes BETWEEN 0 AND 720);

-- ---------------------------------------------------------------------------
-- 2. The day — what was worked beyond a day, and whether anyone still has to say
-- ---------------------------------------------------------------------------
ALTER TABLE attendance
  ADD COLUMN overtime_minutes integer NOT NULL DEFAULT 0
    CHECK (overtime_minutes >= 0),

  -- Separate from the minutes on purpose. The minutes are DERIVED — re-computing the day
  -- reproduces them exactly, which is the property every other column here has. The
  -- approval is a DECISION a person made, and a re-derivation must never silently grant
  -- or revoke one. (Same reasoning as the edit_* columns, which the drain also leaves
  -- alone.)
  ADD COLUMN overtime_approved boolean NOT NULL DEFAULT false,

  -- WHY THIS DAY NEEDS A HUMAN. NULL means it does not.
  --
  --   no_checkout        Nobody pressed CHECK OUT. Closed at a normal day's length by
  --                      the night job; the real question is whether they left at the
  --                      usual time or worked on.
  --   off_site_checkout  There IS a check-out, but it was made outside the geofence on a
  --                      day long enough to be overtime — the 02:00 tap from bed. It
  --                      closes the day and earns nothing until somebody confirms it.
  --   overtime           A clean, on-site overtime day waiting for approval.
  --
  -- Text with a CHECK rather than an enum: this list is a UI concern that will grow, and
  -- an enum value cannot be removed from PostgreSQL once added.
  ADD COLUMN review_reason text
    CHECK (review_reason IN ('no_checkout', 'off_site_checkout', 'overtime')),

  -- Who answered the question, and when. Set together or not at all.
  ADD COLUMN resolved_at timestamptz,
  ADD COLUMN resolved_by uuid REFERENCES users(id),

  -- Stamped by the night job when it ended a day nobody ended themselves. Kept even
  -- after the day is resolved: "this check-out time was invented by a job" is exactly
  -- the provenance somebody disputing a payslip is entitled to.
  ADD COLUMN auto_closed_at timestamptz,

  ADD CONSTRAINT resolution_is_whole CHECK (
    (resolved_at IS NULL AND resolved_by IS NULL)
    OR (resolved_at IS NOT NULL AND resolved_by IS NOT NULL)
  );

-- The review queue's index. Partial, because the queue is by construction a handful of
-- rows out of a company's entire history and a full index would be almost all dead
-- weight.
CREATE INDEX attendance_needs_review_idx
  ON attendance (company_id, work_date DESC)
  WHERE review_reason IS NOT NULL AND resolved_at IS NULL;

-- The night job's own lookup: every day still running, oldest first. Also partial —
-- 'live' is a state a row is in for hours out of its entire life.
CREATE INDEX attendance_open_shifts_idx
  ON attendance (company_id, work_date)
  WHERE live_status = 'live';

-- ---------------------------------------------------------------------------
-- 3. The correction window — the wall this feature could not work behind
-- ---------------------------------------------------------------------------
-- edit_today_only (0003, extended for the drain in 0006) allowed an owner to correct
-- TODAY and nothing else. That is unworkable here, and it was already unworkable:
-- somebody who forgets to check out on Thursday evening is discovered on FRIDAY MORNING,
-- by which time the row is frozen at the database level. The owner could see the broken
-- day, could see what it should say, and had no way at all to fix it.
--
-- A WINDOW, NOT AN OPEN DOOR. Attendance stays correctable for as long as the month it
-- belongs to is still being settled, and then stops — 45 days, which covers "last month
-- is being paid in the first half of this month" with room for a slow payroll and stops
-- well short of a year of rewritable history. Every correction still writes the edit_*
-- columns (who, when, from, to, and a reason), so the record of the change is as durable
-- as the change itself.
--
-- DELETION IS NOT WIDENED. Correcting a day and disposing of one are different acts, and
-- delete_today_only stays exactly as it was.
CREATE FUNCTION public.app_correction_window_days() RETURNS integer
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT 45 $$;

DROP POLICY edit_today_only ON attendance;

CREATE POLICY edit_recent_only ON attendance
  AS RESTRICTIVE FOR UPDATE
  USING (
    public.app_is_system()
    OR (
      public.app_is_owner()
      AND work_date <= public.app_today()
      AND work_date > public.app_today() - public.app_correction_window_days()
    )
  )
  WITH CHECK (
    public.app_is_system()
    OR (
      public.app_is_owner()
      AND work_date <= public.app_today()
      AND work_date > public.app_today() - public.app_correction_window_days()
    )
  );

-- ---------------------------------------------------------------------------
-- 4. checkout_claims — the employee's own account of when they left
-- ---------------------------------------------------------------------------
-- WHY A TABLE AND NOT A COLUMN. The owner usually does not know when somebody left;
-- the employee does. "Ask them" turns the owner's unanswerable question into the
-- employee's easy one, and what comes back is a CLAIM — a statement by one party that
-- the other approves or rejects. That is a request, and this product already models
-- requests as their own tables with their own status (0009 leave, 0012 photo changes).
--
-- It is deliberately NOT late_reasons. That table is prose about a day; this carries a
-- TIME that, once approved, rewrites the record and the hours. Storing a payable
-- quantity in a free-text field is how it ends up unauditable.
CREATE TYPE checkout_claim_status AS ENUM ('pending', 'approved', 'rejected');

CREATE TABLE checkout_claims (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  -- ONE OPEN QUESTION PER DAY. A day does not have competing accounts of itself; asking
  -- again replaces the answer rather than accumulating them.
  attendance_id uuid NOT NULL UNIQUE REFERENCES attendance(id) ON DELETE CASCADE,
  -- Denormalised from attendance so the policies below need no subquery — see 0016 for
  -- why a policy predicate that reads another table is worth avoiding.
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_date     date NOT NULL,

  -- NULL until the employee answers. The row is created by the owner pressing "Ask
  -- them", so it exists as a question before it is an answer.
  claimed_out   timestamptz,
  note          text,

  status        checkout_claim_status NOT NULL DEFAULT 'pending',
  asked_by      uuid REFERENCES users(id),
  asked_at      timestamptz NOT NULL DEFAULT now(),
  answered_at   timestamptz,
  decided_by    uuid REFERENCES users(id),
  decided_at    timestamptz,
  decision_note text,

  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),

  -- A decision is a whole event or none of it — the same shape 0012 uses.
  CONSTRAINT decision_is_whole CHECK (
    (status = 'pending' AND decided_by IS NULL AND decided_at IS NULL)
    OR (status <> 'pending' AND decided_by IS NOT NULL AND decided_at IS NOT NULL)
  ),
  -- Nothing may be approved on an answer that was never given.
  CONSTRAINT approved_needs_an_answer CHECK (
    status <> 'approved' OR claimed_out IS NOT NULL
  ),
  CONSTRAINT answer_is_whole CHECK (
    (claimed_out IS NULL AND answered_at IS NULL)
    OR (claimed_out IS NOT NULL AND answered_at IS NOT NULL)
  )
);

CREATE INDEX checkout_claims_pending_idx
  ON checkout_claims (company_id, status, work_date DESC);

-- ---------------------------------------------------------------------------
-- Grants and RLS — the same layers every tenant table carries
-- ---------------------------------------------------------------------------
-- EXPLICIT, not inherited: the test harness migrates as its own superuser, so ALTER
-- DEFAULT PRIVILEGES does not reach this table (0012, 0015, 0016).
--
-- NO DELETE. An answered question cannot be made to have never been asked — the whole
-- value of the record is that it shows what was claimed and who agreed to it.
GRANT SELECT, INSERT, UPDATE ON checkout_claims TO liveattendance_app;

ALTER TABLE checkout_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_claims FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON checkout_claims
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

-- The employee reads their own; the owner and a delegate read the company's.
CREATE POLICY self_or_owner ON checkout_claims
  AS RESTRICTIVE FOR SELECT
  USING (public.app_sees_all_users() OR user_id = public.app_user_id());

-- ASKING IS THE OWNER'S ACT. An employee cannot open a question about their own day —
-- that would be a way to volunteer an unprompted claim against any date in the window,
-- which is the one thing the approval step is here to prevent.
CREATE POLICY owner_asks ON checkout_claims
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.app_is_system() OR public.app_is_owner());

-- ANSWERING IS THE EMPLOYEE'S; DECIDING IS THE OWNER'S. Both branches are UPDATE
-- because both edit the same row, and the split between them is enforced by the route
-- rather than here: a column-level rule is not expressible in RLS, so the policy grants
-- the row and the handler grants the field.
--
-- USING and WITH CHECK both, for the reason 0016 gives: with USING alone somebody could
-- move a row out from under the predicate and then rewrite it.
CREATE POLICY answer_or_decide ON checkout_claims
  AS RESTRICTIVE FOR UPDATE
  USING (
    public.app_is_system()
    OR public.app_is_owner()
    OR user_id = public.app_user_id()
  )
  WITH CHECK (
    public.app_is_system()
    OR public.app_is_owner()
    OR user_id = public.app_user_id()
  );

COMMIT;
