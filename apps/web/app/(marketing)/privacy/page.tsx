import type { Metadata } from 'next';
import { LegalPage, type Clause } from '../../../components/marketing/LegalPage';
import { env } from '../../../lib/env';
import { legalEntity } from '../../../lib/brand';

export const metadata: Metadata = {
  title: `Privacy Policy — ${env.NEXT_PUBLIC_APP_NAME}`,
  description: `What ${env.NEXT_PUBLIC_APP_NAME} collects, why, how long it keeps it, and who can read it.`,
};

const app = env.NEXT_PUBLIC_APP_NAME;

/**
 * This policy describes the ACTUAL access model, not an aspirational one.
 *
 * CLAUDE.md §10 is explicit: under bring-your-own-database the developer console
 * architecturally could not read tenant records, and now it can. "The guarantee is
 * policy and access control, not architecture… make the privacy policy describe your
 * actual access honestly rather than repeating the v1 claim." A policy that says
 * otherwise would be a false statement to every data principal who reads it.
 */
const CLAUSES: Clause[] = [
  {
    heading: 'Who is responsible for your data',
    paragraphs: [
      `${legalEntity} operates ${app} and stores the records it creates. Under the Digital Personal Data Protection Act 2023 we act as the Data Fiduciary for that data, and your employer — the Owner of the company account — determines who is enrolled and what rules apply.`,
      'If you are an employee and want your data corrected or erased, you may contact either your employer or us directly using the address at the end of this page.',
    ],
  },
  {
    heading: 'What we collect',
    paragraphs: [
      'Account details: your name, email address, phone number if you provide one, your home address as entered at signup, your department and joining date, and a hashed password. We never store your password itself.',
      'Attendance records: the time of each punch, the GPS latitude, longitude and accuracy reported by your device at that moment, the distance from your employer’s configured office location, and, where your employer requires it, a photograph captured at the punch. The Vision app also sends the name and router address of the Wi-Fi network the phone is on, when it can read them, so that office Wi-Fi can confirm the place.',
      'Compensation records: monthly salary, provident fund percentage, allowances and any custom fields your employer configures, together with the dates from which each applies.',
      'Technical records: IP address, browser user agent, and a device identifier — a cookie our server sets on your browser or, in the Vision app, a value kept on the phone, which stays when you sign out — used to notice when one phone signs in or records attendance for more than one person. When that happens the punches are flagged and your employer is told. Request logs carry a request identifier and a company identifier, never a password, token or decrypted field.',
      'Aadhaar number, if your employer asks for it and you supply it. It is optional. It is encrypted at rest, only its last four digits are ever displayed, and it is never included in any list or export of multiple people. We recommend employers do not collect it at all: it serves no attendance purpose.',
    ],
  },
  {
    heading: 'Why we collect it',
    paragraphs: [
      'Location and photographs exist to establish that a punch was made by the right person at the right place. They are used for that, for the audit trail your employer can inspect, and for nothing else. We do not build location profiles, and we receive your location only with a check-in or check-out.',
      'The website cannot read your location in the background. The Vision app can, but only if your employer allows automatic check-in and you turn it on yourself and choose “Allow all the time”. The phone then watches for your arrival at the office and, on a working day around your start time when you have not checked in, reads its location from time to time to see whether you are there. If you are, you are checked in and that location is sent with the check-in. If you are not, the reading is not sent to us or kept.',
      'You can turn automatic check-in off in the app at any time, or take the permission back in the phone’s settings. Check in and Check out still work without it. A punch made with no signal is kept on the phone, with its location, and sent when there is signal.',
      'The Vision app uses the camera only to read your company’s QR code when you join. Nothing it sees there is saved or sent, apart from the code itself.',
    ],
  },
  {
    heading: 'Who can see it',
    paragraphs: [
      'Your employer — the Owner of your company account — can see your attendance, your punch photographs, your location readings and your compensation. That is the purpose of the product.',
      'Other employees cannot see your records. Access is enforced in the database itself rather than only in the interface, so an employee reading any part of the system receives only their own rows.',
      'We can technically read your records. Every customer’s data is held in one database, separated by database-level access controls rather than by physical separation. Our support console connects with a read-only account that has no permission to read attendance, punches or compensation. There is one exception: for punches flagged as suspicious, because the same phone recorded attendance for more than one person on the same day, it can see which employee and which day — not the time, the location or the photograph. We restrict ourselves further by policy — but we are not architecturally prevented from access, and we would rather say so than imply otherwise.',
    ],
  },
  {
    heading: 'How long we keep it',
    paragraphs: [
      // The 90 days here MUST match PHOTO_RETENTION_DAYS on the server. It is stated
      // as a literal because that value is server-side and never exposed to the
      // browser — correctly, but it means the two can drift. A retention period
      // promised in a privacy policy and not honoured by the purge job is a DPDP
      // problem, not a copy problem, so treat changing one as changing both.
      `Punch photographs are deleted after 90 days by an automatic job, and the reference to them removed. The attendance record itself — time, status, location — is retained for as long as your employer's account is active, because payroll and statutory records depend on it.`,
      'One-time codes are deleted shortly after use or expiry. Audit log entries are permanent by design: they are what makes the record of changes trustworthy, and the application is not permitted to delete or alter them.',
      'When a company account is closed, its data is exported on request and then deleted.',
    ],
  },
  {
    heading: 'How it is protected',
    paragraphs: [
      'Passwords are hashed with argon2id. Aadhaar numbers, where collected, are encrypted with AES-256-GCM using a key held outside the database. Photographs are stored in a private bucket and served only through short-lived signed links that expire in five minutes.',
      'All traffic is encrypted in transit. Backups are encrypted, and their passphrase is stored separately from the credentials for the backup storage.',
      'Separation between companies is enforced by row-level security in the database, verified by an automated test and by a check that refuses to start the server if that separation is not in force.',
    ],
  },
  {
    heading: 'Your rights',
    paragraphs: [
      'You may ask for a copy of the personal data we hold about you, ask for it to be corrected, or ask for it to be erased where we are not required to retain it. Employers can export a company’s full data themselves from the Owner console.',
      'Attendance records that have already been used to calculate a payment cannot be altered, including by us. Where a record is wrong, the correction is recorded alongside it with the reason and who made it — the original remains visible.',
      'You may withdraw consent for optional data, such as an Aadhaar number, at any time.',
    ],
  },
  {
    heading: 'Third parties',
    paragraphs: [
      'Photographs are stored with an object storage provider. Email is delivered through an email provider. Maps are rendered by Google Maps, which receives the coordinates being displayed. We do not use advertising or analytics trackers.',
      'We do not sell personal data, and we do not share it with anyone except as necessary to run the Service or where required by law.',
    ],
  },
  {
    heading: 'Changes to this policy',
    paragraphs: [
      'If we change what we collect or who can see it, we will update this page and change the effective date shown at the top. Material changes will be notified to account Owners.',
    ],
  },
];

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy Policy"
      intro={`${app} records where and when you work, and takes your photograph when you do. This page says exactly what is collected, who can read it, and how long it is kept.`}
      clauses={CLAUSES}
    />
  );
}
