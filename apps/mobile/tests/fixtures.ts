import type { SessionUser } from '@liveattendance/shared';
import type { MyRules } from '../src/punch/today';
import { phone } from './phone';

export const ZONE = 'Asia/Kolkata';
export const OFFICE = { lat: 15.49, lng: 73.82 };

/** About `metres` north of the office. */
export const fixAt = (metres: number, accuracy = 10) => ({
  coords: { latitude: OFFICE.lat + metres / 111_195, longitude: OFFICE.lng, accuracy },
});

export const user = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Test Person',
  email: 'test@example.com',
  role: 'employee',
  status: 'approved',
  companyId: '22222222-2222-4222-8222-222222222222',
  companyName: 'Test Company',
  companyCode: 'TESTCODE01',
  timezone: ZONE,
  employeeCode: 'EMP001',
  photoUrl: null,
} satisfies SessionUser;

export const rules: MyRules = {
  requireFacePunch: false,
  requireLocationPunch: true,
  requireQrPunch: false,
  phoneWithCard: false,
  geofence: { label: 'Office', ...OFFICE, radiusM: 30, strict: false },
  timezone: ZONE,
  weekOffDays: [0],
  workdayStart: '09:00',
  halfDayAfter: '09:15',
  absentAfter: '13:00',
  minFullDayMinutes: 480,
  checkoutReminderMinutes: 30,
  wifiPunch: true,
  officeWifiNames: ['Office'],
};

/** Signed in on this phone, with a session that renews. */
export function signIn(): void {
  phone.secure['vision.user'] = JSON.stringify(user);
  phone.secure['vision.refreshToken'] = 'r';
  phone.secure['vision.deviceToken'] = 'd';
}

export const refreshed = { body: { accessToken: 'a', expiresIn: 900, refreshToken: 'r2' } };
export const accepted = {
  body: { accepted: true, workDate: '2026-12-24', punchType: 'in', queued: false, duplicate: false, geofence: { flagged: false, distance: 0, radius: 30 } },
};
export const refusal = (code: string, status = 422) => ({ status, body: { error: { code, message: code } } });
export const sentPunches = () => phone.requests.filter((r) => r.path.startsWith('/attendance/')).map((r) => r.path);
