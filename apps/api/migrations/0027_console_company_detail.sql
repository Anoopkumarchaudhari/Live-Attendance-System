-- 0027_console_company_detail.sql — what the console may read about ONE company
--
-- WHAT THIS IS FOR
--
-- The developer console lists every tenant and can say nothing about any of them. Every
-- real support question is one level down: "everybody in this company is showing as a
-- half day", "nobody can check in", "their staff say the office fence is wrong". All three
-- are answered by the company's RULES, and the console could not read them — so the only
-- way to look was to open a psql session against production, which is both worse access
-- and worse audited than a screen.
--
-- TWO GRANTS, AND THE LINE BETWEEN THEM IS THE POINT
--
-- What this adds is COMPANY CONFIGURATION and one identifier. What it still refuses is
-- everything about a PERSON's work and pay: `attendance`, `punches` and `compensation`
-- remain ungranted to this role, and 0002's test asserts it rather than assuming it.
--
--   attendance_rules   Cutoffs, working hours, the geofence, the ID scheme, the company's
--                      DEFAULT pf and allowance. Every value here is a setting the owner
--                      typed on one screen, and it is what almost every "why is it doing
--                      that" question resolves to.
--
--                      The pay defaults are worth naming explicitly, because they look
--                      like the thing being withheld and are not: `default_pf_percent` is
--                      "new hires start at 12%", a company policy. What a PERSON is paid
--                      lives in `compensation`, which this role cannot read at all.
--
--   users.employee_code  Added to the seven columns 0002 allows. It is the code the
--                      company prints on its own ID cards — an identifier it assigns, not
--                      one it collects — and it is what makes a roster matchable to the
--                      support request that prompted somebody to open this screen.
--
-- STILL WITHHELD, deliberately, and each for its own reason: `joining_date`, `department`
-- and `phone` are employment records; `address` and `aadhaar_cipher` are identity
-- documents; `password_hash` and `face_descriptor` are credentials. None of them answers a
-- question this console exists to answer.

BEGIN;

-- ---------------------------------------------------------------------------
-- attendance_rules
-- ---------------------------------------------------------------------------
GRANT SELECT ON attendance_rules TO liveattendance_ro;

/**
 * THE GRANT ALONE YIELDS NOTHING, which is the mistake 0022 documents for `users` and
 * which is worth repeating here because it fails silently in the same shape.
 *
 * `attendance_rules` is under FORCE ROW LEVEL SECURITY and its only policy compares
 * `company_id` against `app.company_id` — a setting a console connection never makes. So
 * without this the console would read zero rows and the detail panel would render as "this
 * company has no rules configured", which is data-shaped rather than error-shaped and
 * therefore the kind of bug that ships.
 *
 * `TO liveattendance_ro` is what keeps it safe: a policy's role list is matched against
 * the session's real role, and `liveattendance_app` is not a member of this one, so the
 * API can never reach this policy however its own context is set (0022).
 */
CREATE POLICY console_reads ON attendance_rules
  AS PERMISSIVE FOR SELECT
  TO liveattendance_ro
  USING (true);

-- ---------------------------------------------------------------------------
-- users.employee_code
-- ---------------------------------------------------------------------------
-- Column grants are additive, so this adds one column to the seven from 0002 and leaves
-- every other column exactly as unreachable as it was. `SELECT *` on this table still
-- fails outright for this role, which is the intended outcome: the console must name its
-- columns, and the ones it must not have are not nameable.
GRANT SELECT (employee_code) ON users TO liveattendance_ro;

COMMIT;
