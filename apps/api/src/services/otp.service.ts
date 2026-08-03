import type { Pool } from 'pg';
import {
  OTP_ISSUANCE_WINDOW_SECONDS,
  OTP_MAX_ATTEMPTS,
  OTP_MAX_ISSUANCES_PER_WINDOW,
  OTP_RESEND_COOLDOWN_SECONDS,
  OTP_TTL_SECONDS,
  type OtpPurpose,
} from '@liveattendance/shared';
import { generateOtpCode, hashOtp, verifyOtpHash } from './crypto.service.js';

/**
 * OTP issuance and verification (§3.2).
 *
 * otp_challenges is NOT tenant-scoped and has no RLS — a challenge exists before any
 * company does, and the signup flow has no app.company_id to set. All the protection
 * is in this file plus the IP rate limit on the route: 6 digits is a millionth of the
 * search space, so attempt limits are what make it safe, not the hash.
 *
 * The plaintext code is returned from issue() exactly once, to be handed to the
 * mailer. It is never stored, never logged, and never returned to a client.
 */

export type IssueResult =
  | { ok: true; code: string; expiresIn: number; resendAfter: number }
  | { ok: false; reason: 'cooldown' | 'too_many'; retryAfterSeconds: number };

export type VerifyResult =
  | { ok: true }
  | { ok: false; reason: 'no_challenge' | 'expired' | 'wrong_code' | 'exhausted'; attemptsLeft: number };

export async function issueOtp(
  pool: Pool,
  pepper: string,
  email: string,
  purpose: OtpPurpose,
): Promise<IssueResult> {
  // Both limits in one query: 3 issuances per 15 minutes, and 60 seconds between
  // consecutive sends. The cooldown is enforced here rather than only in the UI —
  // a client-side timer stops a confused user, not a script.
  const { rows } = await pool.query<{ recent: string; last_at: Date | null }>(
    `SELECT count(*)::text AS recent, max(created_at) AS last_at
       FROM otp_challenges
      WHERE email = $1 AND purpose = $2
        AND created_at > now() - make_interval(secs => $3)`,
    [email, purpose, OTP_ISSUANCE_WINDOW_SECONDS],
  );

  const recent = Number(rows[0]?.recent ?? 0);
  const lastAt = rows[0]?.last_at ?? null;

  if (lastAt) {
    const sinceLast = (Date.now() - lastAt.getTime()) / 1000;
    if (sinceLast < OTP_RESEND_COOLDOWN_SECONDS) {
      return {
        ok: false,
        reason: 'cooldown',
        retryAfterSeconds: Math.ceil(OTP_RESEND_COOLDOWN_SECONDS - sinceLast),
      };
    }
  }

  if (recent >= OTP_MAX_ISSUANCES_PER_WINDOW) {
    return { ok: false, reason: 'too_many', retryAfterSeconds: OTP_ISSUANCE_WINDOW_SECONDS };
  }

  const code = generateOtpCode();

  // Supersede any live challenge for this email+purpose. Two valid codes at once
  // would double an attacker's chances per guess and confuse a user who requested a
  // resend and then typed the older code.
  await pool.query(
    `UPDATE otp_challenges SET consumed_at = now()
      WHERE email = $1 AND purpose = $2 AND consumed_at IS NULL AND expires_at > now()`,
    [email, purpose],
  );

  await pool.query(
    `INSERT INTO otp_challenges (email, purpose, code_hash, max_attempts, expires_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))`,
    [email, purpose, hashOtp(code, pepper), OTP_MAX_ATTEMPTS, OTP_TTL_SECONDS],
  );

  return {
    ok: true,
    code,
    expiresIn: OTP_TTL_SECONDS,
    resendAfter: OTP_RESEND_COOLDOWN_SECONDS,
  };
}

export async function verifyOtp(
  pool: Pool,
  pepper: string,
  email: string,
  purpose: OtpPurpose,
  code: string,
): Promise<VerifyResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // FOR UPDATE serialises concurrent guesses against the same challenge. Without
    // it, five parallel requests each read attempts=0 and the limit counts to one.
    const { rows } = await client.query<{
      id: string;
      code_hash: string;
      attempts: number;
      max_attempts: number;
      expired: boolean;
    }>(
      `SELECT id, code_hash, attempts, max_attempts, (expires_at <= now()) AS expired
         FROM otp_challenges
        WHERE email = $1 AND purpose = $2 AND consumed_at IS NULL
        ORDER BY created_at DESC
        LIMIT 1
        FOR UPDATE`,
      [email, purpose],
    );

    const challenge = rows[0];
    if (!challenge) {
      await client.query('COMMIT');
      return { ok: false, reason: 'no_challenge', attemptsLeft: 0 };
    }

    if (challenge.expired) {
      await client.query('COMMIT');
      return { ok: false, reason: 'expired', attemptsLeft: 0 };
    }

    if (challenge.attempts >= challenge.max_attempts) {
      await client.query('COMMIT');
      return { ok: false, reason: 'exhausted', attemptsLeft: 0 };
    }

    if (verifyOtpHash(code, pepper, challenge.code_hash)) {
      await client.query(`UPDATE otp_challenges SET consumed_at = now() WHERE id = $1`, [
        challenge.id,
      ]);
      await client.query('COMMIT');
      return { ok: true };
    }

    const { rows: bumped } = await client.query<{ attempts: number }>(
      `UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = $1 RETURNING attempts`,
      [challenge.id],
    );
    const attempts = bumped[0]?.attempts ?? challenge.attempts + 1;

    // The fifth wrong guess kills the challenge outright, so the user must request a
    // new code rather than being left with a dead one that still looks alive.
    if (attempts >= challenge.max_attempts) {
      await client.query(`UPDATE otp_challenges SET consumed_at = now() WHERE id = $1`, [
        challenge.id,
      ]);
      await client.query('COMMIT');
      return { ok: false, reason: 'exhausted', attemptsLeft: 0 };
    }

    await client.query('COMMIT');
    return { ok: false, reason: 'wrong_code', attemptsLeft: challenge.max_attempts - attempts };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Nightly cleanup. PostgreSQL has no TTL index, so consumed and expired rows
 * accumulate forever without this — and otp_challenges is written to on every signup,
 * login and password change.
 */
export async function purgeOtpChallenges(pool: Pool): Promise<number> {
  const { rowCount } = await pool.query(
    `DELETE FROM otp_challenges
      WHERE (consumed_at IS NOT NULL AND consumed_at < now() - interval '1 day')
         OR expires_at < now() - interval '1 day'`,
  );
  return rowCount ?? 0;
}
