-- 0021_push_subscriptions.sql — where a notification is actually delivered to
--
-- WHAT THIS IS FOR
--
-- Every cross-person event in this product is a row plus a polled badge: an employee
-- files leave, the owner's Requests count goes up, and the owner finds out whenever they
-- next open the console. On a phone in a pocket that is not a notification, it is a
-- number waiting to be discovered. This table is what turns those events into something
-- the operating system draws on a lock screen while the app is closed.
--
-- WHAT A ROW IS. Not a person — a DEVICE. Web Push has no concept of a user: the browser
-- hands the page an opaque endpoint URL belonging to Google, Apple or Mozilla, plus two
-- keys the payload must be encrypted to, and delivering to that endpoint wakes that one
-- browser on that one device. So the same employee with the app on a phone and open on a
-- laptop is two rows, and a send fans out over all of them.
--
-- WHY IT IS ITS OWN TABLE RATHER THAN COLUMNS ON `users`
--
-- Three reasons, and the first is decisive:
--
--   1. One user has MANY subscriptions. A `push_endpoint` column on `users` could hold
--      exactly one, so signing in on a second device would silently stop notifying the
--      first — the failure being invisible is what makes it bad, not the missing feature.
--   2. They EXPIRE, constantly. A push service returns 404 or 410 for a subscription the
--      browser has discarded (cache cleared, permission revoked, app uninstalled), and
--      the sender's correct response is DELETE. Deleting a row is ordinary; nulling
--      columns on the roster is a write to `users` on every dead phone.
--   3. THEY DO NOT BELONG TO THE ROSTER. `users` is read by payroll, markAbsent, the
--      leaderboard and the employee directory. A device identifier has no business
--      being carried through any of them.
--
-- USERS ONLY, NOT DELEGATES — a deliberate limit, not an oversight. A delegate's every
-- transaction is opened READ ONLY by design (0019), so they cannot write their own
-- subscription row without routing the insert through the 'system' context and widening
-- the one guarantee that file exists to make. A supervisor who wants to know about a
-- leave request opens the console. If that changes, the honest shape is a `delegate_id`
-- column with the same XOR CHECK `refresh_sessions` carries — not a special case here.

BEGIN;

CREATE TABLE push_subscriptions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  /**
   * THE PUSH SERVICE'S OWN URL for this browser, and the natural key of the row.
   *
   * GLOBALLY UNIQUE, not unique per company, and that is the important part. The endpoint
   * is minted by Google/Apple/Mozilla and is unique across the internet by construction —
   * so scoping the constraint to a company would let the SAME PHYSICAL DEVICE hold rows
   * under two tenants at once. That is not hypothetical: a shared phone at a reception
   * desk, or one person who is staff at one company and owner of another, is exactly the
   * case. Two rows means one message delivered to a device whose current session belongs
   * to somebody else.
   *
   * WHAT THAT COSTS, AND WHY THE ROUTE IS SHAPED THE WAY IT IS. A globally unique index
   * spans tenants, but RLS does not: the row holding a given endpoint under company A is
   * INVISIBLE to a subscribe request from company B, so an `ON CONFLICT (endpoint) DO
   * UPDATE` there would collide with a row the statement is not allowed to see. That is
   * why the route does an explicit UPDATE-then-INSERT and reports the leftover case as a
   * 409 rather than pretending an upsert can span tenants — see push.routes.ts. The
   * client answers the 409 by discarding the browser subscription and taking a fresh
   * one, which mints a NEW endpoint and sidesteps the collision entirely.
   */
  endpoint      text NOT NULL UNIQUE CHECK (endpoint ~ '^https://'),

  /*
   * The two halves of the payload encryption, straight from PushSubscription.toJSON().
   * They are per-subscription PUBLIC key material — the browser keeps the private half —
   * so they are stored as sent. Without them a send can only be a content-free "wake up",
   * which no platform renders usefully.
   */
  p256dh        text NOT NULL,
  auth          text NOT NULL,

  /*
   * Only so a person can recognise their own devices in a list ("Chrome on Windows") and
   * revoke the one they no longer have. Never parsed, never branched on.
   */
  user_agent    text,

  created_at    timestamptz NOT NULL DEFAULT now(),
  /*
   * Stamped on every successful delivery — the one signal that separates a live device
   * from one that has silently stopped acknowledging without ever returning 410. A
   * housekeeping job can prune on it later; nothing reads it today.
   */
  last_used_at  timestamptz
);

-- The only query the sender runs: "every device belonging to these users". The user
-- column leads because that is what it filters on; company_id is there so the index
-- alone answers a tenant-scoped lookup.
CREATE INDEX push_subscriptions_by_user ON push_subscriptions (company_id, user_id);

-- ---------------------------------------------------------------------------
-- Grants and RLS
-- ---------------------------------------------------------------------------
-- Stated, not the control — see 0017. The policies below are.
GRANT SELECT, INSERT, UPDATE, DELETE ON push_subscriptions TO liveattendance_app;

ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_subscriptions FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON push_subscriptions
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

/**
 * YOUR OWN DEVICES, OR THE SENDER. NOT THE OWNER.
 *
 * This is narrower than almost every other table here, and the narrowness is the point.
 * Nearly everything in this schema lets an owner read their whole company, because
 * attendance, salary and leave are the employer's records. A push endpoint is not a
 * record of work — it is a handle on somebody's personal phone, and an owner who could
 * read the list would learn how many devices each employee carries and when each was
 * last used. There is no console screen that needs that.
 *
 * So `app_is_owner()` is deliberately absent, and `app_sees_all_users()` — which would
 * have admitted the owner and a delegate both — is deliberately not used.
 *
 * 'system' is the sender. Delivering a notification means reading the recipient's rows
 * while the caller is somebody else entirely (the employee who filed the leave), and
 * pruning a dead endpoint means DELETEing a row belonging to a person who is not making
 * any request at all. That is precisely the shape 0006 created the system context for:
 * work the server does on a company's behalf with no authenticated user behind it. It is
 * unforgeable from a token and does not widen tenancy.
 */
CREATE POLICY self_or_sender ON push_subscriptions
  AS RESTRICTIVE FOR ALL
  USING      (user_id = public.app_user_id() OR public.app_is_system())
  WITH CHECK (user_id = public.app_user_id() OR public.app_is_system());

COMMIT;
