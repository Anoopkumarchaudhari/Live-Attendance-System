-- 0035_join_decisions.sql — who turned a join request down, and when
--
-- THE PROBLEM THIS SOLVES
--
-- An APPROVAL has always been recorded on the person it was about: `approved_at` and
-- `approved_by`, since 0001. A REJECTION never was. It set `status = 'rejected'` and a
-- reason and stopped there — the who and the when existed only in audit_log, as a row
-- nothing reads back.
--
-- That was invisible while the Requests screen showed nothing but the people still
-- waiting. It shows the decisions already made now, beside the leave and photo
-- histories that always have, and "rejected — by whom, on what day" is the first thing
-- a history row has to say. Reading it out of the audit trail for every row would be a
-- search of that table per rejected person on every load of the screen; the trail is
-- indexed by time, for reading the newest entries, not by who an entry is about.
--
-- So the two facts move onto the row, where their approved counterparts already live.
--
-- FORCE ROW LEVEL SECURITY applies to the table OWNER, which is the role running this
-- migration — a plain UPDATE over `users` here matches nothing, and the backfill below
-- would silently leave every existing rejection without a date. It is lifted on both
-- tables for the duration of this transaction and restored at the end (0024, 0034).

BEGIN;

ALTER TABLE users     NO FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;

ALTER TABLE users
  ADD COLUMN rejected_at timestamptz,
  ADD COLUMN rejected_by uuid REFERENCES users(id);

COMMENT ON COLUMN users.rejected_at IS
  'When a join request was turned down. NULL unless status = rejected. The approved '
  'counterpart is approved_at; a row has one or the other, never both.';

-- ---------------------------------------------------------------------------
-- Backfill, from the one place the facts were kept.
--
-- The newest `employee.reject` entry per person: a request is decided once, so there
-- should be exactly one, and DISTINCT ON makes "should" hold even where it does not.
-- `rejected_by` goes through a lookup rather than straight from `actor_id` so an entry
-- whose actor has since gone cannot break the foreign key and take the migration with it.
-- ---------------------------------------------------------------------------
UPDATE users u
   SET rejected_at = l.at,
       rejected_by = (SELECT o.id FROM users o WHERE o.id = l.actor_id)
  FROM (
    SELECT DISTINCT ON (entity_id) entity_id, at, actor_id
      FROM audit_log
     WHERE action = 'employee.reject' AND entity = 'users'
     ORDER BY entity_id, at DESC
  ) l
 WHERE u.id = l.entity_id
   AND u.status = 'rejected';

-- A rejection the trail does not cover still happened. `updated_at` was set by the
-- rejection itself and a rejected row is almost never touched again, so it is the best
-- date there is — and a history row with an approximate date beats one with none.
UPDATE users
   SET rejected_at = updated_at
 WHERE status = 'rejected' AND rejected_at IS NULL;

-- ---------------------------------------------------------------------------
-- The history's own index: "the newest decisions in this company", which is exactly
-- the query the Requests screen runs. Leads with company_id like every index on a
-- tenant table (RLS adds that predicate to every query), and partial because the
-- people still waiting have neither date and are never in this list.
--
-- One expression rather than two columns: a person is approved or rejected, never
-- both, so COALESCE is simply "when they were decided" and one ordered index answers
-- an ORDER BY … LIMIT without sorting the roster.
-- ---------------------------------------------------------------------------
CREATE INDEX users_join_decisions
  ON users (company_id, (COALESCE(rejected_at, approved_at)) DESC)
  WHERE COALESCE(rejected_at, approved_at) IS NOT NULL;

ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
ALTER TABLE users     FORCE ROW LEVEL SECURITY;

COMMIT;
