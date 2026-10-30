import { describe, expect, it } from 'vitest';
import { employeeIdFromCard, recordedOutcome, scanClock } from '../lib/cardScan';

const ID = '0f3c2a9e-1b2d-4c5e-8f7a-9b8c7d6e5f4a';

describe('what a card has to say', () => {
  it('reads the id out of the console link the card carries', () => {
    expect(employeeIdFromCard(`https://app.example/owner/employees?employee=${ID}`)).toBe(ID);
    expect(
      employeeIdFromCard(`http://192.168.1.4:3000/owner/employees?employee=${ID.toUpperCase()}`),
    ).toBe(ID);
  });

  it('accepts a bare id and nothing else', () => {
    expect(employeeIdFromCard(` ${ID} `)).toBe(ID);
    expect(employeeIdFromCard('https://app.example/owner/employees?employee=not-an-id')).toBeNull();
    expect(employeeIdFromCard(`https://app.example/owner/attendance?employee=${ID}`)).toBeNull();
    expect(employeeIdFromCard('WIFI:S:office;P:secret;;')).toBeNull();
    expect(employeeIdFromCard('')).toBeNull();
  });
});

describe('what a recorded scan says', () => {
  const employee = { id: ID, name: 'Anoop Kumar', employeeCode: 'EMP1001', photoUrl: null };

  it('tells the time the way every column in the app does', () => {
    expect(scanClock('2026-10-29T09:01:00.000Z', 'UTC')).toBe('09:01 AM');
    expect(scanClock('2026-10-29T18:32:00.000Z', 'UTC')).toBe('06:32 PM');
  });

  it('names the direction and the time', () => {
    const outcome = recordedOutcome(
      {
        employee,
        punchType: 'in',
        punchedAt: '2026-10-29T09:01:00.000Z',
        late: null,
        geofence: { flagged: false, distance: 12 },
      },
      'UTC',
    );
    expect(outcome.tone).toBe('success');
    expect(outcome.title).toBe('Checked in 09:01 AM');
    expect(outcome.detail).toBe("Anoop Kumar's arrival is recorded.");
    expect(outcome.employee?.name).toBe('Anoop Kumar');
  });

  it('says when the day is a half day or the scanner was out of range', () => {
    const outcome = recordedOutcome(
      {
        employee,
        punchType: 'out',
        punchedAt: '2026-10-29T12:32:00.000Z',
        late: { halfDayAfter: '09:30', lateByMinutes: 40 },
        geofence: { flagged: true, distance: 180 },
      },
      'UTC',
    );
    expect(outcome.title).toBe('Checked out 12:32 PM');
    expect(outcome.detail).toContain('half day');
    expect(outcome.detail).toContain('180 m');
  });
});
