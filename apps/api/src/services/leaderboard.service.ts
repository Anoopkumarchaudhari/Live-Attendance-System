/**
 * Ranking a month, for an award.
 *
 * PURE ARITHMETIC — every input is an argument, so a rank can be recomputed from stored
 * counts years later and produce the same answer it did at the time. That matters more
 * here than in most places: this decides who gets an award, and "why did she win and not
 * me" is a question an owner has to be able to answer with a straight face.
 *
 * THE SCORE IS THREE THINGS, WEIGHTED. Not one clever number, because a single formula
 * nobody can decompose is one nobody can defend:
 *
 *   attendance   40   how much of what was expected was actually worked
 *   punctuality  30   how often they arrived before the half-day cutoff
 *   hours        30   average length of a working day, against a full day
 *
 * WHAT IT DELIBERATELY DOES NOT DO:
 *
 *   * Punish approved leave. Those days are removed from what was EXPECTED rather than
 *     scored as a miss — leave is an entitlement the owner granted, and an award that
 *     quietly costs people for taking it is worse than no award. Unapproved absence is
 *     a different thing and is scored as one.
 *   * Reward overtime. The hours component is capped at a full day, so a fourteen-hour
 *     day scores exactly like an eight-hour one. Ranking staff by hours present with no
 *     ceiling is a machine for producing burnout and dishonest punches.
 *   * Rank somebody who barely appears in the month. Below a floor of expected days the
 *     numbers are noise — two perfect days for a late joiner would top the table — so
 *     they are listed as unranked rather than given a flattering score.
 */

/** Below this many expected working days, a score says more about the calendar. */
export const MIN_RANKED_DAYS = 5;

export const WEIGHTS = { attendance: 40, punctuality: 30, hours: 30 } as const;

export interface LeaderboardInput {
  userId: string;
  name: string;
  employeeCode: string | null;
  department: string | null;
  /**
   * Working days in the range for THIS person: the company's working days, minus
   * approved leave, minus anything before they joined. The denominator of everything.
   */
  expectedDays: number;
  presentDays: number;
  halfDays: number;
  absentDays: number;
  /** Approved leave. Reported so the screen can show it; never scored. */
  leaveDays: number;
  /** Days whose first punch was after the half-day cutoff. */
  lateDays: number;
  /** Total worked minutes across the range. */
  workedMinutes: number;
  /** attendance_rules.min_full_day_minutes — what a full day is at this company. */
  fullDayMinutes: number;
}

export interface LeaderboardRow extends LeaderboardInput {
  /** 0–100, one decimal. Null when there were too few days to rank. */
  score: number | null;
  /** The three parts, each 0–100, so the screen can show the working. */
  parts: { attendance: number; punctuality: number; hours: number };
  /** Average worked minutes across the days they actually worked. */
  averageMinutes: number;
  /** 1-based. Null for anyone unranked. */
  rank: number | null;
  ranked: boolean;
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const round1 = (value: number): number => Math.round(value * 10) / 10;

/**
 * Scores one person. Exported for its own test — the weighting is the part somebody
 * will want to argue with, and it should be arguable against a table of cases.
 */
export function scoreOne(input: LeaderboardInput): LeaderboardRow {
  const worked = input.presentDays + input.halfDays;

  /*
   * A HALF DAY COUNTS AS HALF, which is the whole reason it is a status. Counting it as
   * present would make the cutoff meaningless; counting it as absent would make a
   * fifteen-minute delay cost the same as not turning up.
   */
  const attendance = input.expectedDays
    ? clamp01((input.presentDays + input.halfDays * 0.5) / input.expectedDays)
    : 0;

  /*
   * Punctuality is measured against days WORKED, not days expected. Otherwise an
   * absence would be counted twice — once here and once above — and two people with
   * identical records would separate purely by which component happened to be heavier.
   */
  const punctuality = worked ? clamp01((worked - input.lateDays) / worked) : 0;

  const averageMinutes = worked ? Math.round(input.workedMinutes / worked) : 0;

  // Capped at a full day. See the header: no reward for overtime.
  const hours = input.fullDayMinutes
    ? clamp01(averageMinutes / input.fullDayMinutes)
    : 0;

  const parts = {
    attendance: round1(attendance * 100),
    punctuality: round1(punctuality * 100),
    hours: round1(hours * 100),
  };

  const ranked = input.expectedDays >= MIN_RANKED_DAYS;

  const score = ranked
    ? round1(
        (attendance * WEIGHTS.attendance +
          punctuality * WEIGHTS.punctuality +
          hours * WEIGHTS.hours) /
          ((WEIGHTS.attendance + WEIGHTS.punctuality + WEIGHTS.hours) / 100),
      )
    : null;

  return { ...input, parts, averageMinutes, score, ranked, rank: null };
}

/**
 * Scores everybody and puts them in order.
 *
 * THE TIE-BREAK IS SPELLED OUT because ties are common — a small team in a good month
 * can produce three people on 100.0, and an award has to go to one of them for a reason
 * somebody can repeat. Fewest absences first, then most hours, then name, which is
 * total: two rows can never compare equal, so the order does not depend on the sort
 * being stable or on what order the database happened to return.
 *
 * Unranked people are sorted to the end and keep a null rank rather than being dropped —
 * a new joiner missing from the list entirely reads as a bug to the owner looking for
 * them.
 */
export function rankAll(inputs: readonly LeaderboardInput[]): LeaderboardRow[] {
  const scored = inputs.map(scoreOne);

  scored.sort((a, b) => {
    if (a.ranked !== b.ranked) return a.ranked ? -1 : 1;
    if (!a.ranked) return a.name.localeCompare(b.name);

    return (
      (b.score ?? 0) - (a.score ?? 0) ||
      a.absentDays - b.absentDays ||
      b.workedMinutes - a.workedMinutes ||
      a.name.localeCompare(b.name)
    );
  });

  let position = 0;
  for (const row of scored) {
    if (row.ranked) {
      position += 1;
      row.rank = position;
    }
  }

  return scored;
}
