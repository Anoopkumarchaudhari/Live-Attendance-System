import { describe, expect, it } from 'vitest';
import { noPunchLine } from '../lib/dayLine';

/**
 * What a day with no times says.
 *
 * The phone rows used to draw three em dashes under three headings for every one of
 * these, which made a Sunday off, a public holiday, approved leave and an unexplained
 * absence render identically. These assertions are here because that is a regression
 * nobody would file: the row would still look tidy, it would just stop saying which of
 * the four it was.
 */
describe('noPunchLine', () => {
  it('separates a day with no shift due from a day with a shift missed', () => {
    // The distinction the dashes lost. One of these is payroll's problem.
    expect(noPunchLine('weekend')).toBe('Week off — no shift');
    expect(noPunchLine('holiday')).toBe('Holiday — no shift');
    expect(noPunchLine('leave')).toBe('On leave');
    expect(noPunchLine('absent')).toBe('No punch recorded');
  });

  it('reports a working day with no punches as exactly that', () => {
    // Reachable when a status was set by hand and no punch backs it up. The row must
    // not claim times it does not have.
    expect(noPunchLine('present')).toBe('No punch recorded');
    expect(noPunchLine('half_day')).toBe('No punch recorded');
  });

  it('degrades to a sentence for a status it has never heard of', () => {
    // The callers take this off a server payload. A status added server-side before the
    // web app knows about it must render a row, not throw one away.
    expect(noPunchLine('sabbatical')).toBe('No punch recorded');
    expect(noPunchLine('')).toBe('No punch recorded');
  });
});
