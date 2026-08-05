import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';

/**
 * Deciding WHO a face belongs to — on the server.
 *
 * The device runs the CNN and produces an embedding; this decides whose it is. That
 * split is the whole security argument for the feature:
 *
 *   - A client cannot name a person. It submits a vector, and the vector has to
 *     genuinely resemble a template already enrolled before anything is recorded. The
 *     previous shape — device matches locally, then tells the server who it was —
 *     meant a tampered client could punch in anybody on the roster by asserting a name.
 *   - The identity that ends up on the attendance row is therefore chosen by code the
 *     employee cannot edit, against data they cannot read.
 *
 * WHAT IT STILL DOES NOT PROVE. A stolen embedding replayed by a script would match,
 * and liveness is measured on the device where it can be faked. This raises the cost
 * of buddy-punching and produces a photo an owner can check; it is not an unforgeable
 * factor and the code does not pretend otherwise.
 */

/**
 * Cosine similarity above which two embeddings are the same person.
 *
 * Higher than the client's own display threshold on purpose. This is a 1:N search
 * across a roster rather than a 1:1 confirmation, and the chance of a coincidental
 * match grows with every additional person — so identification has to be stricter
 * than verification, not equally strict.
 */
export const IDENTIFY_THRESHOLD = 0.7;

/**
 * How far the best match must beat the runner-up.
 *
 * A face that resembles two colleagues almost equally is not identified, it is
 * ambiguous — siblings, twins, or simply a poor frame. Recording attendance for the
 * marginally-higher score would silently pick one of them. Refusing asks the person to
 * try again, which costs seconds and cannot mark the wrong person present.
 */
export const IDENTIFY_MARGIN = 0.05;

/**
 * The bar a live face must clear against the ACCOUNT HOLDER'S OWN template.
 *
 * This is the check that makes a shared password insufficient. Everything else about a
 * punch — the session, the geofence, the clock — is satisfied by whoever is holding
 * the phone; this is the only part that asks whether that person is the employee.
 *
 * The same number as IDENTIFY_THRESHOLD, on purpose. A 1:1 comparison could in
 * principle be looser (there is no roster of near-misses to collide with), but the
 * looseness would be spent in exactly the wrong place: the failure it admits is
 * "somebody who looks a bit like you", which is the entire attack. Two people who
 * genuinely resemble each other are the reason the number is not lower.
 *
 * MUST STAY >= the browser's FACE_MATCH_THRESHOLD in apps/web/lib/face.ts. If the
 * client accepts a score the server refuses, the person is told "Matched — hold still"
 * and then told the face did not match, which reads as the system being broken rather
 * than as a refusal.
 */
export const VERIFY_THRESHOLD = 0.7;

/**
 * The lowest liveness and anti-spoof scores a punch may CLAIM.
 *
 * Both numbers are measured in the browser, because they need the video and the server
 * never sees it — so this cannot detect a lie. What it does is close the gap between
 * the two sides: the scanner already refuses to submit a frame below these thresholds,
 * and until now the server accepted whatever arrived. A punch claiming `liveness: 0.1`
 * therefore came from something that is not this app, and there is no reason to record
 * it as if the check had passed.
 *
 * MUST MATCH FACE_LIVENESS_THRESHOLD / FACE_ANTISPOOF_THRESHOLD in apps/web/lib/face.ts.
 * A server floor above the client's would refuse frames the scanner was happy with,
 * which reads as the app being broken rather than as a refusal.
 */
export const LIVENESS_FLOOR = 0.6;

export interface EnrolledFace {
  name: string;
  descriptor: number[];
}

/**
 * A fingerprint of one submitted embedding — see migration 0014.
 *
 * Rounded to six decimals before hashing. A float64 round-trip through JSON can change
 * the last bit or two of the same value, so hashing the raw text would make two copies
 * of one recording hash differently and defeat the check. Six decimals is far finer
 * than any two genuine captures ever agree to, so rounding cannot make DIFFERENT faces
 * collide — it only makes identical bytes stay identical.
 */
export function descriptorHash(descriptor: readonly number[]): string {
  const canonical = descriptor.map((value) => value.toFixed(6)).join(',');
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * Has this exact embedding been submitted before?
 *
 * A camera cannot produce the same 1024 floats twice — lighting, pose and sensor noise
 * all move them, and two consecutive frames of a motionless face already differ. So a
 * repeat is not a coincidence to be weighed; it is a stored capture being re-sent, and
 * the only thing that can produce one is a client that has been tampered with.
 *
 * Scoped to the user, and RLS scopes it to the company. Deliberately NOT scoped to a
 * time window: an embedding captured once is worth replaying forever, so "recently" is
 * the wrong bound. The partial index in 0014 keeps it cheap.
 */
export async function seenDescriptorBefore(
  client: PoolClient,
  userId: string,
  hash: string,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `SELECT 1 FROM punches
      WHERE user_id = $1 AND face_descriptor_hash = $2
      LIMIT 1`,
    [userId, hash],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * One person's own template — not the roster.
 *
 * Explicitly `WHERE id = $1` rather than leaning on RLS: `self_or_owner` reads
 * `app_is_owner() OR user_id = app_user_id()`, so it stops narrowing for an owner, and
 * an owner punching would otherwise be compared against whichever colleague's row
 * happened to sort first.
 */
export async function fetchEnrolledFace(
  client: PoolClient,
  userId: string,
): Promise<EnrolledFace | null> {
  const { rows } = await client.query<{ name: string; face_descriptor: number[] | null }>(
    `SELECT name, face_descriptor FROM users WHERE id = $1 AND status = 'approved'`,
    [userId],
  );

  const row = rows[0];
  if (!row?.face_descriptor || row.face_descriptor.length === 0) return null;
  return { name: row.name, descriptor: row.face_descriptor };
}

/**
 * Is this the account holder?
 *
 * Deliberately returns the score alongside the verdict so the caller can record what
 * was measured. A refusal that stores nothing leaves an owner unable to tell a near
 * miss (bad light, a new beard) from a stranger.
 */
export function verifyAgainstOwnFace(
  descriptor: readonly number[],
  enrolled: readonly number[],
): { matched: boolean; similarity: number } {
  const similarity = cosineSimilarity(descriptor, enrolled);
  return { matched: similarity >= VERIFY_THRESHOLD, similarity };
}

export interface Candidate {
  id: string;
  name: string;
  employeeCode: string | null;
  descriptor: number[];
}

export type IdentifyResult =
  | { ok: true; user: Omit<Candidate, 'descriptor'>; similarity: number }
  | { ok: false; reason: 'no_match' | 'ambiguous' | 'nobody_enrolled'; similarity: number };

/** Same arithmetic as the browser's, so both sides agree on what a score means. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }

  if (normA === 0 || normB === 0) return 0;
  return Math.min(1, Math.max(0, dot / (Math.sqrt(normA) * Math.sqrt(normB))));
}

/**
 * Every enrolled face in the company.
 *
 * No company predicate — RLS supplies it, so this can only ever see one roster. The
 * descriptors never leave the server: they are read, compared, and discarded.
 */
export async function fetchEnrolledFaces(client: PoolClient): Promise<Candidate[]> {
  const { rows } = await client.query<{
    id: string;
    name: string;
    employee_code: string | null;
    face_descriptor: number[];
  }>(
    `SELECT id, name, employee_code, face_descriptor
       FROM users
      WHERE status = 'approved' AND face_descriptor IS NOT NULL`,
  );

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    employeeCode: row.employee_code,
    descriptor: row.face_descriptor,
  }));
}

export function identify(descriptor: readonly number[], candidates: Candidate[]): IdentifyResult {
  if (candidates.length === 0) {
    return { ok: false, reason: 'nobody_enrolled', similarity: 0 };
  }

  let best: { candidate: Candidate; score: number } | null = null;
  let runnerUp = 0;

  for (const candidate of candidates) {
    const score = cosineSimilarity(descriptor, candidate.descriptor);
    if (!best || score > best.score) {
      // The previous best becomes the runner-up, which is what the margin is measured
      // against — tracking only the maximum would lose the comparison entirely.
      if (best) runnerUp = best.score;
      best = { candidate, score };
    } else if (score > runnerUp) {
      runnerUp = score;
    }
  }

  if (!best || best.score < IDENTIFY_THRESHOLD) {
    return { ok: false, reason: 'no_match', similarity: best?.score ?? 0 };
  }
  if (candidates.length > 1 && best.score - runnerUp < IDENTIFY_MARGIN) {
    return { ok: false, reason: 'ambiguous', similarity: best.score };
  }

  return {
    ok: true,
    similarity: best.score,
    user: {
      id: best.candidate.id,
      name: best.candidate.name,
      employeeCode: best.candidate.employeeCode,
    },
  };
}
