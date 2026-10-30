/**
 * The employee ID card's pure parts: the barcode above all, because a barcode that is
 * one module out scans as a different code or not at all, and nothing on screen would
 * show it.
 */

import { describe, expect, it } from 'vitest';
import {
  addressLinesOf,
  cardLines,
  code128,
  consoleLink,
  cardPages,
  guidelinesFor,
  initialsOf,
  matchesSearch,
} from '../lib/employeeCard';

describe('initials', () => {
  it('takes the first two words', () => {
    expect(initialsOf('Anoop Kumar')).toBe('AK');
    expect(initialsOf('  himanshu   verma sharma ')).toBe('HV');
    expect(initialsOf('Ram')).toBe('R');
    expect(initialsOf('')).toBe('?');
  });
});

describe('Code 128B', () => {
  it('computes the check symbol the way a reader does', () => {
    // The worked example from the Code 128 specification literature: "Wikipedia" → 88.
    expect(code128('Wikipedia').checksum).toBe(88);
  });

  it('is eleven modules a symbol and thirteen for the stop', () => {
    const { widths, modules } = code128('TN00123');
    // start + 7 characters + check = 9 symbols of 6 widths, plus the 7-width stop.
    expect(widths).toHaveLength(9 * 6 + 7);
    expect(modules).toBe(9 * 11 + 13);
    expect(widths.every((w) => w >= 1 && w <= 4)).toBe(true);
  });

  it('starts with Start B and ends with the stop pattern', () => {
    const { widths } = code128('A');
    expect(widths.slice(0, 6)).toEqual([2, 1, 1, 2, 1, 4]);
    expect(widths.slice(-7)).toEqual([2, 3, 3, 1, 1, 1, 2]);
  });

  it('replaces a character it cannot encode rather than refusing the code', () => {
    expect(() => code128('EMP‑1')).not.toThrow();
    expect(code128('EMP‑1').modules).toBe(code128('EMP 1').modules);
  });
});

describe('the lines on the front', () => {
  const base = {
    id: 'u1',
    name: 'Anoop Kumar',
    employeeCode: 'EMP1001',
    department: 'Floor',
    email: 'anoop@example.com',
    phone: '+91 98765 43210',
    joiningDate: '2024-01-15',
  };

  it('prints every line when every value is there', () => {
    expect(cardLines(base).map((l) => l.label)).toEqual(['Employee ID', 'Email', 'Phone', 'Joined']);
    expect(cardLines(base)[3]?.value).toBe('15-01-2024');
  });

  it('leaves out what is empty instead of printing a dash', () => {
    const lines = cardLines({ ...base, phone: null, joiningDate: null });
    expect(lines.map((l) => l.label)).toEqual(['Employee ID', 'Email']);
  });

  it('still shows an ID line for somebody without a code', () => {
    expect(cardLines({ ...base, employeeCode: null })[0]?.value).toBe('—');
  });
});

describe('the back', () => {
  it('writes the address the way an envelope does', () => {
    expect(
      addressLinesOf({ line1: '123 Business Park', line2: 'Sector 62', city: 'Noida', state: 'Uttar Pradesh', pincode: '201309' }),
    ).toEqual(['123 Business Park', 'Sector 62', 'Noida, Uttar Pradesh 201309']);
    expect(addressLinesOf({ line1: null, line2: null, city: 'Pune', state: null, pincode: null })).toEqual(['Pune']);
    expect(addressLinesOf({ line1: null, line2: null, city: null, state: null, pincode: null })).toEqual([]);
  });

  it('names the company in the first guideline', () => {
    expect(guidelinesFor('TechNova')[0]).toBe('This card is the property of TechNova.');
    expect(guidelinesFor('TechNova')).toHaveLength(5);
  });

  it('links the QR code to the person in the console', () => {
    expect(consoleLink('u 1', 'https://app.example/')).toBe('https://app.example/owner/employees?employee=u%201');
  });
});

describe('the roster search', () => {
  const person = { name: 'Anoop Kumar', employeeCode: 'EMP1001', department: 'Floor', email: 'anoop@example.com' };

  it('matches anywhere, in any case, on any of the four fields', () => {
    expect(matchesSearch(person, 'noop')).toBe(true);
    expect(matchesSearch(person, 'emp1001')).toBe(true);
    expect(matchesSearch(person, 'FLOOR')).toBe(true);
    expect(matchesSearch(person, 'example.com')).toBe(true);
    expect(matchesSearch(person, 'priya')).toBe(false);
  });

  it('needs every word to land somewhere, and matches everyone on nothing', () => {
    expect(matchesSearch(person, 'anoop floor')).toBe(true);
    expect(matchesSearch(person, 'anoop sales')).toBe(false);
    expect(matchesSearch(person, '   ')).toBe(true);
    expect(matchesSearch({ ...person, employeeCode: null, department: null }, 'anoop')).toBe(true);
  });
});

describe('the printed pages', () => {
  it('chunks a selection two to a page', () => {
    expect(cardPages([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(cardPages([], 2)).toEqual([]);
    expect(cardPages([1, 2], 0)).toEqual([[1], [2]]);
  });
});
