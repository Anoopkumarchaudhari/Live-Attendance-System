import { describe, expect, it } from 'vitest';
import {
  chosenEmployees,
  describeEmployees,
  filterEmployees,
  matchesEmployee,
} from '../components/console/EmployeeFilter';

describe('filterEmployees', () => {
  const people = [
    { id: '1', name: 'Jayant Bhola', employeeCode: 'EMP1000' },
    { id: '2', name: 'Anoop Kumar', employeeCode: 'EMP1001' },
    { id: '3', name: 'ram', employeeCode: null },
  ];

  it('matches on name or code, case-insensitively', () => {
    expect(filterEmployees(people, 'anoop').map((p) => p.id)).toEqual(['2']);
    expect(filterEmployees(people, 'emp10').map((p) => p.id)).toEqual(['1', '2']);
    expect(filterEmployees(people, 'RAM').map((p) => p.id)).toEqual(['3']);
  });

  it('returns everybody for a blank query, and nobody for a miss', () => {
    expect(filterEmployees(people, '   ')).toHaveLength(3);
    expect(filterEmployees(people, 'zzz')).toHaveLength(0);
  });
});

/**
 * The employee picker's pure parts.
 *
 * Pinned for the same reason the status filter's are: the failure that matters reads as
 * working. A `matchesEmployee` that treats the empty set as "match nobody" opens the
 * attendance table and the payroll blank on a screen nobody has touched.
 */

const roster = [
  { id: 'u1', name: 'Jayant Bhola', employeeCode: 'EMP1000' },
  { id: 'u2', name: 'Anoop Kumar', employeeCode: 'EMP1001' },
  { id: 'u3', name: 'Himanshu Verma', employeeCode: 'EMP1002' },
  { id: 'u4', name: 'Abhishek sharma', employeeCode: null },
];

describe('matchesEmployee', () => {
  it('matches everybody when nobody is ticked', () => {
    const none = new Set<string>();
    for (const person of roster) expect(matchesEmployee(none, person.id)).toBe(true);
  });

  it('matches exactly the people ticked', () => {
    const two = new Set(['u1', 'u3']);
    expect(roster.filter((p) => matchesEmployee(two, p.id)).map((p) => p.id)).toEqual([
      'u1',
      'u3',
    ]);
  });

  it('drops a row with no user id once anybody is ticked', () => {
    // An employee's own rows carry no userId. Unfiltered they all show; narrowed, a row
    // that cannot be attributed must not be attributed to whoever was picked.
    expect(matchesEmployee(new Set(), undefined)).toBe(true);
    expect(matchesEmployee(new Set(['u1']), undefined)).toBe(false);
  });
});

describe('chosenEmployees', () => {
  it('is empty when nothing is narrowed', () => {
    expect(chosenEmployees(roster, new Set())).toEqual([]);
  });

  it('comes back in roster order, whatever order the boxes were ticked in', () => {
    const picked = chosenEmployees(roster, new Set(['u3', 'u1']));
    expect(picked.map((p) => p.id)).toEqual(['u1', 'u3']);
  });
});

describe('describeEmployees', () => {
  it('is null for the whole roster, so the line is left off the sheet', () => {
    expect(describeEmployees([])).toBeNull();
  });

  it('names people while the names fit, then counts them', () => {
    expect(describeEmployees(roster.slice(0, 1))).toBe('Jayant Bhola');
    expect(describeEmployees(roster.slice(0, 2))).toBe('Jayant Bhola, Anoop Kumar');
    expect(describeEmployees(roster)).toBe('4 employees');
  });

  it('counts past a single name when asked to, for filenames', () => {
    expect(describeEmployees(roster.slice(0, 1), 1)).toBe('Jayant Bhola');
    expect(describeEmployees(roster.slice(0, 2), 1)).toBe('2 employees');
  });
});
