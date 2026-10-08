-- 0032_device_alerts.sql — one phone, several accounts
--
-- THE FRAUD THIS IS FOR
--
-- Anoop checks in and signs out. On the same phone he signs in as Priya and checks her
-- in, then as Kiran and checks him in. In 'location' mode (the default since 0028) every
-- one of those punches is genuine as far as the server can tell: a real session, a real
-- fix inside the fence, a real clock. The session is the whole of the identity, so three
-- passwords on one handset are three people present.
--
-- 'face' mode already refuses it, and stays the only thing that proves WHO was holding
-- the phone. What this adds works in both modes and asks a different question: WHICH
-- PHONE was it? The API now gives every browser a signed, httpOnly identifier that
-- survives signing out (services/device.service.ts), and `punches.device_hash` — a
-- column that has existed since 0001 and has been NULL on every row ever written —
-- finally carries it. One phone recording attendance for two accounts on the same day is
-- then a plain fact the database can see.
--
-- IT FLAGS. IT DOES NOT REFUSE. A worker with no smartphone borrowing a colleague's is
-- the same shape as the fraud, and the people using this app are the ones least able to
-- recover from a punch that was turned away at the gate. So the punch records as it
-- always did, the owner is told, and the owner — who knows whether those two share a
-- phone — decides what it means.
--
-- FOUR THINGS, in the order the feature uses them:
--
--   1. an index, so "who else punched from this phone today" is a lookup
--   2. `refresh_sessions.device_hash`, so the same question can be asked at sign-in
--   3. `suspicious_punches`, the flagged punches themselves
--   4. `notifications`, where the owner's alert is stored

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. punches.device_hash becomes queryable
-- ---------------------------------------------------------------------------
-- The drain asks "every punch from this phone", bounded to one working day, once per
-- punch that carries a device. Leads with company_id like every index on a tenant table
-- (RLS adds that predicate to every query). Partial, because every row written before
-- this migration is NULL and can never match.
CREATE INDEX punches_by_device
  ON punches (company_id, device_hash, punched_at DESC)
  WHERE device_hash IS NOT NULL;

COMMENT ON COLUMN punches.device_hash IS
  'SHA-256 prefix of the server-issued device identifier (the la_device cookie) the punch '
  'arrived with. Says which browser was used, never who was holding it. NULL on rows '
  'written before 0032.';

-- ---------------------------------------------------------------------------
-- 2. Which phone a session was opened on
-- ---------------------------------------------------------------------------
-- So a sign-in can ask "was somebody else just using this phone?" — the moment the
-- pattern above starts, before any punch exists to flag.
--
-- NULL for delegates and for every session opened before this migration. The policy on
-- this table is untouched: a session is still readable only by its own subject or by
-- the 'system' context, which is what the sign-in check runs under.
ALTER TABLE refresh_sessions
  ADD COLUMN device_hash text;

CREATE INDEX refresh_sessions_by_device
  ON refresh_sessions (company_id, device_hash)
  WHERE device_hash IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. suspicious_punches
-- ---------------------------------------------------------------------------
-- WHY ITS OWN TABLE RATHER THAN A COLUMN ON `punches`
--
--   1. THE FLAG ARRIVES LATE. The first punch from a phone is unremarkable when it is
--      written; it becomes suspicious when a second account uses the same phone an hour
--      later. A column would mean going back to UPDATE a row in what is otherwise an
--      append-only log of what physically happened.
--   2. THE DEVELOPER CONSOLE HAS TO COUNT THEM, and its role has no grant on `punches`
--      and must not get one (0002, 0022). A separate table can be opened to it column by
--      column — who and which day, and nothing about where or exactly when.
--   3. Almost no punch is ever flagged. A sparse table costs nothing for the rest.

CREATE TABLE suspicious_punches (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,

  -- One flag per punch. UNIQUE is what makes the drain's INSERT ... ON CONFLICT DO
  -- NOTHING idempotent: every later punch from the same phone re-runs the same
  -- statement over the same rows.
  punch_id    uuid NOT NULL UNIQUE REFERENCES punches(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  -- The day the punch was FILED UNDER (attendance.work_date), which for a check-out in
  -- the small hours is the shift it closed, not the date on the clock.
  work_date   date NOT NULL,
  punch_type  punch_type  NOT NULL,
  punched_at  timestamptz NOT NULL,
  device_hash text NOT NULL,

  -- One reason today. Text rather than an enum because the next one (a new device, an
  -- impossible journey) should not need an ALTER TYPE to be recorded.
  reason      text NOT NULL DEFAULT 'shared_device',
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE suspicious_punches IS
  'Punches recorded from a device that also punched for a different account on the same '
  'working day. A flag for a human to look at, not a verdict: two people sharing a phone '
  'produce the same rows as one person punching for two.';

CREATE INDEX suspicious_punches_by_user ON suspicious_punches (company_id, user_id, work_date DESC);
-- The console reads a window of recent days across every tenant, so that scan is by day
-- first — the same exception, for the same reason, as activity_daily_by_day in 0022.
CREATE INDEX suspicious_punches_by_day ON suspicious_punches (work_date DESC);

-- Stated, not the control — see 0017. The policies below are.
GRANT SELECT, INSERT, UPDATE, DELETE ON suspicious_punches TO liveattendance_app;

ALTER TABLE suspicious_punches ENABLE ROW LEVEL SECURITY;
ALTER TABLE suspicious_punches FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON suspicious_punches
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

/**
 * THE EMPLOYER'S RECORD, NOT THE EMPLOYEE'S. An employee does not read these — not even
 * their own. A flag is an open question an owner has not asked yet, and a screen that
 * showed somebody "you are under suspicion" before anyone had looked would be the app
 * making an accusation the code above is careful not to make.
 *
 * READS and WRITES are split the way 0019 split them everywhere else: a delegate may
 * see what the owner sees (`app_sees_all_users`) and may write nothing
 * (`app_writes_all_users`). The writer in practice is the 'system' context — the drain
 * is what inserts these rows.
 *
 * `TO liveattendance_app` ON THE READ POLICY IS LOAD-BEARING, and it is the one place
 * this table differs from `punches`. A RESTRICTIVE policy with no role list applies to
 * EVERY role, the developer console's included — and the console never sets `app.role`,
 * so `app_sees_all_users()` is NULL for it and the policy would filter out every row.
 * The report would then draw "nothing flagged" for every company for ever, which is
 * data-shaped rather than error-shaped: the failure 0022 and 0027 both warn about. No
 * other console-readable table carries a restrictive SELECT policy, which is why this
 * has not come up before. Scoped to the API's role, it narrows the API and leaves the
 * console to the `console_reads` policy below.
 */
CREATE POLICY employer_reads ON suspicious_punches
  AS RESTRICTIVE FOR SELECT
  TO liveattendance_app
  USING (public.app_sees_all_users());

CREATE POLICY employer_inserts ON suspicious_punches
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.app_writes_all_users());

CREATE POLICY employer_updates ON suspicious_punches
  AS RESTRICTIVE FOR UPDATE
  USING      (public.app_writes_all_users())
  WITH CHECK (public.app_writes_all_users());

CREATE POLICY employer_deletes ON suspicious_punches
  AS RESTRICTIVE FOR DELETE
  USING (public.app_writes_all_users());

/**
 * THE DEVELOPER CONSOLE: WHO AND WHICH DAY, AND NOTHING FINER.
 *
 * This is a deliberate widening of what 0022 promised, and it should be read as one.
 * Until now the console could say nothing about any individual's attendance. From here
 * it can say that a named employee had a punch flagged on a given day — because a
 * report of suspected fraud that cannot name anybody is not a report.
 *
 * WHAT IS STILL WITHHELD is everything that makes a punch a location trace: `punched_at`
 * (the time), and `punch_id`, which would be a foreign key into the table this role
 * cannot read at all. A COLUMN grant rather than a table grant, for the reason 0022
 * gives about audit_log: `SELECT *` fails outright for this role, so the console must
 * name its columns and the ones it must not have are not nameable.
 *
 * The privacy page describes this access in the same words. Keep the two in step.
 */
GRANT SELECT (company_id, user_id, work_date, punch_type, device_hash, reason, created_at)
  ON suspicious_punches TO liveattendance_ro;

CREATE POLICY console_reads ON suspicious_punches
  AS PERMISSIVE FOR SELECT
  TO liveattendance_ro
  USING (true);

-- ---------------------------------------------------------------------------
-- 4. notifications
-- ---------------------------------------------------------------------------
-- WHAT WAS MISSING. A push notification is a courtesy that reaches a device which
-- granted permission, was installed, and had signal — and then it is gone. Everything
-- pushed so far could afford that, because each one pointed at a row that was already
-- on a screen: a leave request, a join request, a notice. A device alert points at
-- nothing. If the push did not land, there would be no trace anywhere that the system
-- had noticed anything at all.
--
-- So the alert is a ROW first and a push second. The row is what the owner's
-- Notifications screen lists and what the bell counts; the push is the nudge to open it.
--
-- ONE ROW PER RECIPIENT, like push_subscriptions and for the same reason: "read" is a
-- fact about one person. Only the owner receives anything today, but nothing here
-- assumes that.

CREATE TABLE notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  /** Who it is FOR — not who it is about. The people it is about are in `data`. */
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  /** 'shared_device_punch' | 'shared_device_login'. Unconstrained for the reason
   *  `suspicious_punches.reason` is. */
  kind        text NOT NULL,

  /**
   * WHAT MAKES TWO EVENTS THE SAME NOTIFICATION — the kind, the day and the phone.
   *
   * A third account on the same phone that morning UPDATES the row about the first two
   * (and marks it unread again) rather than adding a second one beside it. Three rows
   * saying "2 people", "3 people", "4 people" about one phone on one day is three things
   * to dismiss and one thing to know.
   */
  dedupe_key  text NOT NULL,

  title       text NOT NULL,
  body        text NOT NULL,
  /** Root-relative: where tapping it lands. The same value the push carries. */
  url         text NOT NULL,
  /** The structured half — who, which day, which punches — for the screen to draw. */
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,

  read_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  /** Moves when the row is rewritten by a later event; the list is ordered by it. */
  updated_at  timestamptz NOT NULL DEFAULT now(),

  UNIQUE (company_id, user_id, dedupe_key)
);

CREATE INDEX notifications_inbox ON notifications (company_id, user_id, updated_at DESC);
-- The bell. Read on every console page and polled every minute, so it is its own
-- partial index: the unread rows for one person are a handful at most.
CREATE INDEX notifications_unread ON notifications (company_id, user_id) WHERE read_at IS NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON notifications TO liveattendance_app;

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON notifications
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

/**
 * YOURS, OR THE SENDER'S. The same shape as `self_or_sender` on push_subscriptions:
 * the recipient reads and marks their own, and the 'system' context writes them — the
 * drain and the sign-in check both run with no authenticated owner in the picture.
 *
 * Not readable by the developer console. It names employees in `data`, and the console
 * has `suspicious_punches` for the part of this it is allowed to know.
 */
CREATE POLICY recipient_or_sender ON notifications
  AS RESTRICTIVE FOR ALL
  USING      (user_id = public.app_user_id() OR public.app_is_system())
  WITH CHECK (user_id = public.app_user_id() OR public.app_is_system());

COMMIT;
