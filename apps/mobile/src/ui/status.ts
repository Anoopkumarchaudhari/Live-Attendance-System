import { colors } from './theme';

/**
 * A day's status as the website marks it (PersonalCalendar.tsx): one letter, a strong
 * colour for the letter and words, and a soft one for the wash behind them.
 */
export interface DayTone {
  letter: string;
  ink: string;
  wash: string;
}

const TONES: Record<string, DayTone> = {
  present: { letter: 'P', ink: colors.present, wash: colors.presentSoft },
  half_day: { letter: 'H', ink: colors.half, wash: colors.halfSoft },
  absent: { letter: 'A', ink: colors.absent, wash: colors.absentSoft },
  leave: { letter: 'L', ink: colors.leave, wash: colors.leaveSoft },
  weekend: { letter: 'W', ink: colors.ink2, wash: colors.weekoff },
  holiday: { letter: 'F', ink: colors.holiday, wash: colors.holiday },
};

export function dayTone(status: string): DayTone {
  return TONES[status] ?? { letter: '', ink: colors.ink2, wash: colors.weekoff };
}

/** The calendar's key, in the website's order. */
export const LEGEND: readonly { status: string; label: string }[] = [
  { status: 'present', label: 'Present' },
  { status: 'half_day', label: 'Half day' },
  { status: 'absent', label: 'Absent' },
  { status: 'leave', label: 'Leave' },
  { status: 'weekend', label: 'Week off' },
  { status: 'holiday', label: 'Holiday' },
];
