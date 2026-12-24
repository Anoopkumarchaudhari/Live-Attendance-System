import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

/** The policy must say what the Vision app really does (apps/mobile/src/auto). */
const policy = readFileSync(fileURLToPath(new URL('../app/(marketing)/privacy/page.tsx', import.meta.url)), 'utf8');

it('admits background location and how to turn it off', () => {
  expect(policy).not.toMatch(/no background location/i);
  expect(policy).toContain('Allow all the time');
  expect(policy).toContain('You can turn automatic check-in off');
});

it('names the Wi-Fi details sent with a punch', () => {
  expect(policy).toMatch(/name and router address of the Wi-Fi/);
});

it('says what the camera in the app is for', () => {
  expect(policy).toMatch(/uses the camera only to read your company’s QR code/);
});
