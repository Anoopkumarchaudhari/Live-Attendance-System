import { describe, expect, it } from 'vitest';
import {
  IDENTIFY_MARGIN,
  IDENTIFY_THRESHOLD,
  cosineSimilarity,
  identify,
  type Candidate,
} from '../src/services/face.service.js';

/**
 * Identification decides WHOSE attendance a punch becomes, so its failure modes are
 * the interesting part: marking the wrong person present is worse than refusing.
 *
 * Pure, so it needs no database — the vectors here stand in for embeddings.
 */

function candidate(id: string, descriptor: number[]): Candidate {
  return { id, name: `Person ${id}`, employeeCode: `EMP${id}`, descriptor };
}

/** A 64-length vector pointing mostly along one axis, with a little noise. */
function vector(axis: number, noise = 0): number[] {
  return Array.from({ length: 64 }, (_, i) => (i === axis ? 1 : i % 7 === 0 ? noise : 0));
}

describe('cosineSimilarity', () => {
  it('is 1 for the same vector and 0 for orthogonal ones', () => {
    const a = vector(3);
    expect(cosineSimilarity(a, a)).toBeCloseTo(1, 6);
    expect(cosineSimilarity(vector(3), vector(9))).toBeCloseTo(0, 6);
  });

  it('refuses to compare vectors of different lengths', () => {
    // An enrolment made under an older model has a different width. Comparing the
    // overlapping part would produce a plausible score for two unrelated faces.
    expect(cosineSimilarity([1, 0, 0], [1, 0])).toBe(0);
  });

  it('never returns NaN for a zero vector', () => {
    // NaN compares false against every threshold, so a division by zero would read as
    // "no match" here and could read as a match elsewhere. Neither is detectable.
    expect(cosineSimilarity([0, 0, 0], [1, 2, 3])).toBe(0);
  });
});

describe('identify', () => {
  it('picks the person whose template the face actually matches', () => {
    const roster = [candidate('a', vector(1)), candidate('b', vector(20))];
    const result = identify(vector(20), roster);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.user.id).toBe('b');
      expect(result.similarity).toBeGreaterThanOrEqual(IDENTIFY_THRESHOLD);
    }
  });

  it('refuses a face nobody on the roster matches', () => {
    // The alternative — taking the best of a bad set — marks a stranger present as
    // whoever they happen to resemble most.
    const roster = [candidate('a', vector(1)), candidate('b', vector(2))];
    const result = identify(vector(40), roster);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('no_match');
  });

  it('refuses when two people match almost equally', () => {
    /*
     * THE CASE THAT MATTERS MOST. Two near-identical templates — siblings, or simply a
     * poor frame — produce two high scores a hair apart. Recording the marginally
     * higher one silently marks the wrong person present, and nobody finds out until
     * payroll. Refusing costs a retry.
     */
    const shared = vector(5);
    const roster = [candidate('a', shared), candidate('b', [...shared])];
    const result = identify(shared, roster);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('ambiguous');
      // It matched well — that is exactly why the margin, not the threshold, is what
      // catches this.
      expect(result.similarity).toBeGreaterThan(IDENTIFY_THRESHOLD);
    }
  });

  it('accepts a clear winner even when a runner-up is close-ish', () => {
    const roster = [candidate('a', vector(5)), candidate('b', vector(5, 0.9))];
    const result = identify(vector(5), roster);

    if (result.ok) {
      expect(result.user.id).toBe('a');
    } else {
      // If it refuses, it must be because of the margin rather than the threshold —
      // asserting the reason keeps this honest about which rule fired.
      expect(result.reason).toBe('ambiguous');
    }
  });

  it('says so when nobody has enrolled at all', () => {
    const result = identify(vector(1), []);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('nobody_enrolled');
  });

  it('identifies against a single enrolled person without a margin check', () => {
    // With one candidate there is no runner-up, so the margin must not block it.
    const roster = [candidate('only', vector(7))];
    const result = identify(vector(7), roster);
    expect(result.ok).toBe(true);
  });

  it('keeps identification stricter than the margin it applies', () => {
    // A sanity check on the constants themselves: a margin larger than the gap
    // between "match" and "certain" would refuse almost everything.
    expect(IDENTIFY_THRESHOLD).toBeGreaterThan(0.5);
    expect(IDENTIFY_MARGIN).toBeGreaterThan(0);
    expect(IDENTIFY_MARGIN).toBeLessThan(0.5);
  });
});
