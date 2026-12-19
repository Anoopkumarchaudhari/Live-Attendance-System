"use client";

import { useState } from "react";
import type { DayStatus } from "@liveattendance/shared";
import { PunchCard } from "../../components/attendance/PunchCard";
import type { PunchState } from "../../components/attendance/punchState";
import {
  AttendanceTable,
  type AttendanceRow,
} from "../../components/attendance/AttendanceTable";
import {
  EyeDialog,
  type DayEvidence,
  type PunchEvidence,
} from "../../components/attendance/EyeDialog";
import { GeofenceCard } from "../../components/attendance/GeofenceCard";
import {
  MonthCalendar,
  type CalendarDay,
} from "../../components/console/MonthCalendar";
import { Drawer } from "../../components/ui/Drawer";
import { Segmented } from "../../components/ui/Segmented";
import { Dropdown } from "../../components/ui/Dropdown";
import {
  PeriodFilter,
  monthPeriod,
  type Period,
} from "../../components/console/PeriodFilter";
import { GroupByFilter } from "../../components/console/GroupByFilter";
import { EmployeeFilter } from "../../components/console/EmployeeFilter";
import { StatusFilter } from "../../components/console/StatusFilter";
import { OvertimeFilter } from "../../components/console/OvertimeFilter";
import { DownloadMenu } from "../../components/console/DownloadMenu";
import { EmptyRoster, NowSheet, NowSheetSkeleton } from "../../components/console/dashboard/NowSheet";
import { AlertsPanel } from "../../components/console/dashboard/AlertsPanel";
import { FeatureHub } from "../../components/console/dashboard/FeatureHub";
import { LatestArrivals, TopList } from "../../components/console/dashboard/PeopleCards";
import { employeeAlerts, ownerAlerts, type AttentionData } from "../../lib/alerts";
import { employeeFeatures, ownerFeatures } from "../../lib/features";
import { PersonalCalendar, type PersonalDay } from "../../components/console/PersonalCalendar";
import {
  AttendanceRing,
  HoursChart,
  TodayCard,
} from "../../components/console/dashboard/EmployeePanels";
import { DepartmentsCard } from "../../components/console/dashboard/DepartmentsCard";
import { YearCalendar } from "../../components/console/dashboard/YearCalendar";
import { DaySheet } from "../../components/console/dashboard/DaySheet";
import {
  EmployeeCardBack,
  EmployeeCardFront,
  FitFace,
  type CardData,
} from "../../components/console/EmployeeCard";
import { EmployeeCardGrid } from "../../components/console/EmployeeCardGrid";
import { ScanOnlyCard } from "../../components/attendance/ScanOnlyCard";
import { ScanOutcomeList } from "../../components/attendance/CardScanner";
import type { GroupBy } from "../../lib/attendanceGroups";
import { ToastProvider, useToast } from "../../components/ui/Toast";
import { AlertProvider } from "../../components/ui/AlertDialog";
import {
  Button,
  Card,
  Field,
  KpiSkeleton,
  KpiTile,
  Skeleton,
  StatusChip,
} from "../../components/ui/primitives";
import { LetterDesignGallery } from "../../components/letters/LetterDesignGallery";
import { LetterDocument } from "../../components/letters/LetterDocument";
import { ScaledLetter } from "../../components/letters/ScaledLetter";
import { defaultPages, fillPages, previewValue } from "../../lib/letters";

/**
 * DESIGN_PROMPT.md §8 — every component, every state, before anything is wired to
 * real data. The seven punch states come first because §8 names them explicitly.
 *
 * All times are fixed offsets from a single `BASE` rather than `new Date()` at render:
 * a preview whose values move on every reload cannot be compared against yesterday's
 * screenshot, which is most of what a gallery is for.
 */

const BASE = new Date("2026-03-17T09:14:00");
const at = (minutes: number) => new Date(BASE.getTime() + minutes * 60_000);

const noop = async () => {};

const PUNCH_STATES: { title: string; note: string; state: PunchState }[] = [
  {
    title: "1 — Not started",
    note: "Check in is live — navy, waves radiating. Check out is inert beside it. No confirmation: an accidental check-in costs nothing.",
    state: { kind: "not_started" },
  },
  {
    title: "2 — Live",
    note: "The pair has swapped: check out is red and radiating, check in inert. Pulsing dot; elapsed time ticks in .tnum so the width never changes.",
    state: { kind: "live", firstIn: BASE, workedMinutes: 214 },
  },
  {
    title: "3 — Checked out",
    note: "Day over. BOTH buttons inert — one check in and one check out per day — and the reason is printed underneath.",
    state: {
      kind: "checked_out",
      firstIn: BASE,
      lastOut: at(508),
      workedMinutes: 508,
      dayStatus: "present",
    },
  },
  {
    title: "4 — On leave",
    note: "No button at all. The slot keeps its height so the card does not resize when leave is approved mid-day.",
    state: { kind: "leave", approvedBy: "Priya Nair" },
  },
  {
    title: "5 — Week off",
    note: "Still offers a punch — someone working a Sunday must be able to record it — and says what happens if they do.",
    state: { kind: "weekend", label: "Week off" },
  },
  {
    title: "5b — Holiday",
    note: "Same shape, named day.",
    state: { kind: "holiday", label: "Holi" },
  },
  {
    title: "6 — Cooldown (disabled WITH a reason)",
    note: "§9: the punch button never renders disabled without a visible reason. 64px, so it does not resize when the countdown ends.",
    state: { kind: "cooldown", next: "out", secondsLeft: 47 },
  },
  {
    title: "7 — Success hold",
    note: "Five seconds where there is NOTHING to tap, so a second tap has nowhere to land. Wash fires once, never loops.",
    state: { kind: "success", just: "in", at: BASE },
  },
];

const ALL_STATUSES: DayStatus[] = [
  "present",
  "half_day",
  "absent",
  "leave",
  "weekend",
  "holiday",
];

const ROWS: AttendanceRow[] = [
  {
    id: "1",
    employeeCode: "EMP-0041",
    name: "Anil Kumar",
    workDate: "2026-03-17",
    firstIn: "2026-03-17T09:14:00",
    lastOut: "2026-03-17T18:02:00",
    workedMinutes: 508,
    dayStatus: "present",
    editable: true,
    edited: null,
  },
  {
    id: "2",
    employeeCode: "EMP-0042",
    name: "Priya Nair",
    workDate: "2026-03-17",
    firstIn: "2026-03-17T09:02:00",
    lastOut: "2026-03-17T13:30:00",
    workedMinutes: 268,
    dayStatus: "half_day",
    editable: true,
    edited: {
      by: "Owner",
      at: "2026-03-17T19:00:00",
      reason: "Forgot to check out; confirmed with the site supervisor.",
    },
  },
  {
    id: "3",
    employeeCode: "EMP-0043",
    name: "Rahul Sethi",
    workDate: "2026-03-16",
    firstIn: null,
    lastOut: null,
    workedMinutes: 0,
    dayStatus: "absent",
    editable: false,
    edited: null,
  },
  {
    id: "4",
    employeeCode: null,
    name: "Meera Das",
    workDate: "2026-03-16",
    firstIn: null,
    lastOut: null,
    workedMinutes: 0,
    dayStatus: "leave",
    editable: false,
    edited: null,
  },
  // Status corrected: the chip says Present over an arrival the cutoff would have made
  // an absence, and the row has to say who decided that and what it was before.
  {
    id: "5",
    employeeCode: "EMP-0044",
    name: "Kiran Rao",
    workDate: "2026-03-17",
    firstIn: "2026-03-17T13:50:00",
    lastOut: null,
    workedMinutes: 0,
    dayStatus: "present",
    editable: true,
    edited: null,
    statusCorrection: {
      to: "present",
      from: "absent",
      by: "Owner",
      at: "2026-03-17T14:05:00",
      reason: "At the client's site all morning.",
    },
  },
];

/**
 * A 1×1 transparent GIF.
 *
 * The CSP on a published preview blocks every external host, so a placeholder service
 * would leave these panels permanently empty — which is the one thing a gallery of
 * photo states must not do.
 */
const PIXEL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/**
 * The zone these fixtures are rendered in.
 *
 * UTC, and not because anybody's office is there. A real payload carries the company's
 * own zone from `companies.timezone`; the gallery has no company, so picking any real
 * zone would be inventing one — and the lint rule that bans zone literals outside that
 * column is right to say so. UTC keeps the printed clock equal to the fixture's own ISO
 * text, which is what makes these panels readable as examples.
 */
const PREVIEW_ZONE = "UTC";

/** Fills in the fields every fixture shares, so each one below states only its point. */
function punch(over: Partial<PunchEvidence> & { id: string }): PunchEvidence {
  return {
    direction: "in",
    at: "2026-03-17T09:14:00.000Z",
    photoUrl: null,
    photoExpired: false,
    distanceMetres: 38,
    accuracyMetres: 12,
    flagged: false,
    faceVerified: true,
    faceSimilarity: 0.91,
    source: "web",
    ...over,
  };
}

const EVIDENCE: Record<"clean" | "expired" | "flagged", DayEvidence> = {
  // The ordinary day: both punches photographed, both checked, both inside the fence.
  clean: {
    attendanceId: "1",
    employeeName: "Anil Kumar",
    employeeCode: "GFD1001",
    workDate: "2026-03-17",
    dayStatus: "present",
    timezone: PREVIEW_ZONE,
    profilePhotoUrl: PIXEL,
    punches: [
      punch({ id: "p1", photoUrl: PIXEL }),
      punch({
        id: "p2",
        direction: "out",
        at: "2026-03-17T17:44:00.000Z",
        photoUrl: PIXEL,
      }),
    ],
  },
  // Past the retention window. The photo is gone BECAUSE THE SYSTEM WORKS, and this
  // state exists in the gallery to check that it reads that way rather than as loss.
  expired: {
    attendanceId: "2",
    employeeName: "Rahul Sethi",
    employeeCode: "GFD1002",
    workDate: "2025-11-02",
    dayStatus: "present",
    timezone: PREVIEW_ZONE,
    profilePhotoUrl: PIXEL,
    punches: [punch({ id: "p3", photoExpired: true, faceSimilarity: 0.88 })],
  },
  // Everything that can be wrong at once: outside the fence, a poor fix, and a punch
  // taken while the database was unreachable so no comparison happened.
  flagged: {
    attendanceId: "3",
    employeeName: "Meera Das",
    employeeCode: null,
    workDate: "2026-03-17",
    dayStatus: "present",
    timezone: PREVIEW_ZONE,
    profilePhotoUrl: null,
    punches: [
      punch({
        id: "p4",
        direction: "out",
        at: "2026-03-17T17:44:00.000Z",
        distanceMetres: 412,
        accuracyMetres: 30,
        flagged: true,
        faceVerified: false,
        faceSimilarity: null,
      }),
    ],
  },
};

const NEEDS = { pendingJoins: 1, pendingLeave: 3, lateNoReason: 2, deviceAlerts: 1, unsetSalary: 4 };
const ATTENTION: AttentionData = {
  photoRequests: 2,
  checkoutAnswers: 1,
  subscriptions: {
    expired: 1,
    dueSoon: 2,
    next: [
      { id: "a", name: "Office internet", expiryDate: "2026-03-12", daysLeft: -12, autoRenew: false },
      { id: "b", name: "Company domain", expiryDate: "2026-03-27", daysLeft: 3, autoRenew: false },
      { id: "c", name: "Accounting software", expiryDate: "2026-04-15", daysLeft: 22, autoRenew: true },
    ],
  },
  holidays: [{ date: "2026-03-30", name: "Company day", daysAway: 6 }],
};

/** One person's month: mostly present, with one of each other thing. Today is the 24th. */
const OWN_MONTH: PersonalDay[] = Array.from({ length: 31 }, (_, i) => {
  const n = i + 1;
  const date = `2026-03-${String(n).padStart(2, "0")}`;
  const isWeekOff = new Date(`${date}T00:00:00Z`).getUTCDay() === 0;
  const blank = { date, dayStatus: null, isWeekOff, holidayName: null, firstIn: null, lastOut: null };
  if (n === 6) return { ...blank, unrecorded: null, holidayName: "Holi" };
  if (n === 2) return { ...blank, unrecorded: "before_joining" as const };
  if (isWeekOff) return { ...blank, unrecorded: n > 24 ? ("upcoming" as const) : null };
  if (n > 24) return { ...blank, unrecorded: "upcoming" as const };
  if (n === 24) return { ...blank, dayStatus: "absent", unrecorded: null };
  if (n === 11) return { ...blank, dayStatus: "absent", unrecorded: null };
  if (n === 17 || n === 18) return { ...blank, dayStatus: "leave", unrecorded: null };
  const late = n % 7 === 0;
  const overtimeMinutes = n % 5 === 0 ? 75 : 0;
  return {
    ...blank,
    dayStatus: late ? "half_day" : "present",
    unrecorded: null,
    firstIn: `${date}T0${late ? 6 : 3}:${late ? "20" : "58"}:00.000Z`,
    lastOut: `${date}T${overtimeMinutes ? 13 : 12}:45:00.000Z`,
    workedMinutes: (late ? 385 : 490 + (n % 4) * 9) + overtimeMinutes,
    overtimeMinutes,
    isLate: late,
  };
});

const CALENDAR: CalendarDay[] = Array.from({ length: 28 }, (_, i) => {
  const day = i + 1;
  const date = `2026-03-${String(day).padStart(2, "0")}`;
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (day === 6)
    return {
      date,
      present: 0,
      halfDay: 0,
      absent: 0,
      leave: 0,
      isWeekOff: false,
      holidayName: "Holi",
    };
  if (dow === 0)
    return {
      date,
      present: 0,
      halfDay: 0,
      absent: 0,
      leave: 0,
      isWeekOff: true,
      holidayName: null,
    };
  /*
   * Forty people, with the absences varied enough that all three bands appear: most
   * days nearly everybody is in, a few lose a handful, and two lose a quarter or more.
   * The 24th is "today" (see CALENDAR_TODAY) — half the floor has checked in so far —
   * and everything after it is still to come and carries no numbers at all.
   */
  if (day > 24)
    return { date, present: 0, halfDay: 0, absent: 0, leave: 0, isWeekOff: false, holidayName: null };
  if (day === 24)
    return {
      date,
      present: 0,
      halfDay: 0,
      absent: 39,
      leave: 1,
      checkedIn: 21,
      isWeekOff: false,
      holidayName: null,
    };

  const absent = day === 10 ? 14 : day === 17 ? 9 : day % 5 === 0 ? 6 : day % 3;
  const leave = day % 4 === 0 ? 2 : 0;
  const halfDay = day % 3 === 0 ? 2 : 0;
  return {
    date,
    present: 40 - absent - leave - halfDay,
    halfDay,
    absent,
    leave,
    isWeekOff: false,
    holidayName: null,
  };
});

/** A signature for the card alone: a squiggle, so the slot is not empty. */
const CARD_SIGNATURE =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><path d="M6 30c12-18 20-22 24-14s-2 18 6 12 14-20 22-14 2 16 10 8 16-14 24-8 10 10 22 2" fill="none" stroke="#16191c" stroke-width="2" stroke-linecap="round"/></svg>',
  );

const CARD_COMPANY: CardData["company"] = {
  name: "TechNova Solutions",
  companyCode: "TN0001",
  logoUrl: "/icon.png",
  address: { line1: "123 Business Park", line2: "Sector 62", city: "Noida", state: "Uttar Pradesh", pincode: "201309" },
};

const CARD_COMPLETE: CardData = {
  employee: {
    id: "u1",
    name: "Anoop Kumar",
    employeeCode: "TN00123",
    department: "Software Engineer",
    email: "anoop.kumar@technova.com",
    phone: "+91 98765 43210",
    joiningDate: "2024-01-15",
    status: "approved",
    photoUrl: "/icon.png",
  },
  company: CARD_COMPANY,
  signing: { signatoryName: "Priya Singh", signatoryTitle: "HR Manager", signatureUrl: CARD_SIGNATURE },
};

const CARD_BARE: CardData = {
  employee: {
    id: "u2",
    name: "Himanshu Verma",
    employeeCode: "TN00124",
    department: "Floor",
    email: "himanshu@technova.com",
    phone: null,
    joiningDate: "2025-06-02",
    status: "approved",
    photoUrl: null,
  },
  company: { ...CARD_COMPANY, logoUrl: null },
  signing: { signatoryName: null, signatoryTitle: null, signatureUrl: null },
};

const CARD_LONG: CardData = {
  employee: {
    id: "u3",
    name: "Venkatanarasimharajuvaripeta Subramaniam",
    employeeCode: null,
    department: null,
    email: "v.subramaniam@technova.com",
    phone: "+91 91234 56789",
    joiningDate: null,
    status: "approved",
    photoUrl: null,
  },
  company: CARD_COMPANY,
  signing: { signatoryName: "Priya Singh", signatoryTitle: null, signatureUrl: CARD_SIGNATURE },
};

/** The gallery's fixed "today", so the calendar shows one and three days still to come. */
const CALENDAR_TODAY = "2026-03-24";

/**
 * A letter for the ten designs to be drawn with.
 *
 * THE SIGNATURE AND THE STAMP ARE INLINE SVG, not files. This route runs with no session
 * and no storage, and the thing most worth seeing here is where those two land on the
 * page — the stamp across the signature and the rule under it — which a preview with
 * neither would not show at all. There is deliberately no logo: half the designs have a
 * fallback for a company that has not uploaded one, and this is where it gets looked at.
 */
const svg = (markup: string) => `data:image/svg+xml;utf8,${encodeURIComponent(markup)}`;

const SAMPLE_SIGNATURE = svg(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 80"><path d="M8 58c18-34 30-44 36-30s-14 34-4 32 22-40 32-36-6 30 4 28 16-26 26-24-2 22 8 20 20-18 30-18 6 14 18 12 26-10 54-12" fill="none" stroke="#1d3fa3" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
);

const SAMPLE_STAMP = svg(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><g fill="none" stroke="#b3202c" stroke-width="3"><circle cx="60" cy="60" r="54"/><circle cx="60" cy="60" r="38"/></g><text x="60" y="56" text-anchor="middle" font-family="Arial" font-size="13" font-weight="700" fill="#b3202c">NORTHWIND</text><text x="60" y="74" text-anchor="middle" font-family="Arial" font-size="10" fill="#b3202c">BENGALURU</text></svg>',
);

const SAMPLE_LETTERHEAD = {
  companyName: "Northwind Fabrication",
  address: "14 Residency Road\nBengaluru, Karnataka 560025",
  phone: "+91 80 1234 5678",
  email: "hr@northwind.example",
  website: "northwind.example",
  registration: "GSTIN 29ABCDE1234F1Z5",
};

const SAMPLE_LETTER = {
  letterhead: SAMPLE_LETTERHEAD,
  logoUrl: null,
  pages: fillPages(
    defaultPages("offer"),
    { company_name: SAMPLE_LETTERHEAD.companyName, signatory_name: "Ravi Sharma" },
    previewValue,
  ),
  owner: {
    signatureUrl: SAMPLE_SIGNATURE,
    stampUrl: SAMPLE_STAMP,
    name: "Ravi Sharma",
    title: "Director",
  },
  employee: { name: previewValue("employee_name"), signatureUrl: null },
};

export function PreviewClient() {
  return (
    <AlertProvider>
      <ToastProvider>
        <Gallery />
      </ToastProvider>
    </AlertProvider>
  );
}

function Gallery() {
  const [drawer, setDrawer] = useState(false);
  const [range, setRange] = useState<"today" | "week" | "month">("week");
  const [sort, setSort] = useState<"name" | "code" | "department">("name");
  const [period, setPeriod] = useState<Period>(() => monthPeriod("2026-08"));
  const [groupBy, setGroupBy] = useState<GroupBy>("none");
  const [employees, setEmployees] = useState<Set<string>>(() => new Set());
  const [statuses, setStatuses] = useState<Set<string>>(() => new Set());
  const [overtime, setOvertime] = useState(false);
  const [evidence, setEvidence] = useState<DayEvidence | null>(null);
  const [letterDesign, setLetterDesign] = useState(1);
  const toast = useToast();

  return (
    <main className="mx-auto max-w-content px-4 py-8 sm:px-6">
      <header className="mb-8">
        <h1 className="text-display text-brand-ink">Component preview</h1>
        <p className="mt-1 text-body text-ink2">
          Every state, before anything is wired to real data. Resize to 360,
          768, 1280 and 1920; toggle your OS between light and dark and between
          full and reduced motion — all four have to hold.
        </p>
      </header>

      <Section title="§3.4 — Punch states">
        <div className="grid gap-6 lg:grid-cols-2">
          {PUNCH_STATES.map((s) => (
            <div key={s.title}>
              <h3 className="mb-2 text-h2 text-brand-ink">{s.title}</h3>
              <PunchCard
                dayStatus={null}
                liveStatus={null}
                firstIn={null}
                lastOut={null}
                workedMinutes={0}
                holidayName="Holi"
                onPunch={noop}
                forcedState={s.state}
              />
              <p className="mt-2 text-label text-ink3">{s.note}</p>
            </div>
          ))}

          <div>
            <h3 className="mb-2 text-h2 text-brand-ink">
              Live — with queued offline punches
            </h3>
            <PunchCard
              dayStatus={null}
              liveStatus={null}
              firstIn={null}
              lastOut={null}
              workedMinutes={0}
              onPunch={noop}
              pendingCount={3}
              forcedState={{ kind: "live", firstIn: BASE, workedMinutes: 214 }}
            />
            <p className="mt-2 text-label text-ink3">
              The amber dot is one of only two elements permitted to loop.
            </p>
          </div>

          <div>
            <h3 className="mb-2 text-h2 text-brand-ink">
              Interactive — real state machine
            </h3>
            <PunchCard
              dayStatus={null}
              liveStatus="not_started"
              firstIn={null}
              lastOut={null}
              workedMinutes={0}
              onPunch={noop}
            />
            <p className="mt-2 text-label text-ink3">
              Tap CHECK IN: success holds 5s, then the 60s cooldown, then CHECK
              OUT with its confirmation sheet. Double-tap it — only one punch
              lands.
            </p>
          </div>

          <div>
            <h3 className="mb-2 text-h2 text-brand-ink">Error path</h3>
            <PunchCard
              dayStatus={null}
              liveStatus="not_started"
              firstIn={null}
              lastOut={null}
              workedMinutes={0}
              onPunch={async () => {
                throw new Error(
                  "You are 340 m outside the office. Move closer and try again.",
                );
              }}
            />
            <p className="mt-2 text-label text-ink3">
              A rejected punch reports why, in role=&quot;alert&quot;, and does
              not start a cooldown — the user has to be able to retry
              immediately.
            </p>
          </div>
        </div>
      </Section>

      <Section title="§4.3 — Status chips">
        <p className="mb-3 text-body text-ink2">
          Every one carries its letter. Roughly one man in twelve cannot
          separate the green from the red, and the calendar leans on exactly
          that pair.
        </p>
        <div className="flex flex-wrap gap-2">
          {ALL_STATUSES.map((s) => (
            <StatusChip key={s} status={s} />
          ))}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {ALL_STATUSES.map((s) => (
            <StatusChip key={s} status={s} showLabel={false} />
          ))}
        </div>
        <p className="mt-2 text-label text-ink3">
          Compact variant for table cells — the label is still there for a
          screen reader.
        </p>
      </Section>

      <Section title="§4.6 — Buttons">
        {/*
         * Every variant in every state. Rest, hover and pressed are the real rules —
         * `.is-hover` and `.is-active` mirror the pointer states so forty buttons can
         * show them at once — and disabled is the real attribute.
         */}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-label text-ink3">
            <thead>
              <tr className="font-mono uppercase tracking-[0.08em]">
                <th className="py-2 pr-4 text-left font-medium">Variant</th>
                <th className="py-2 pr-4 text-left font-medium">Rest</th>
                <th className="py-2 pr-4 text-left font-medium">Hover</th>
                <th className="py-2 pr-4 text-left font-medium">Pressed</th>
                <th className="py-2 text-left font-medium">Disabled</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {(
                [
                  ["Primary", "btn-primary"],
                  ["Secondary", "btn-secondary"],
                  ["Ghost", "btn-ghost"],
                  ["Accent", "btn-accent"],
                  ["Check in", "btn-checkin"],
                  ["Check out", "btn-checkout"],
                  ["Reject", "btn-danger"],
                  ["Deactivate", "btn-warn"],
                  ["Approve", "btn-success"],
                ] as const
              ).map(([label, variant]) => (
                <tr key={variant}>
                  <td className="py-3 pr-4 font-mono text-ink2">{variant}</td>
                  <td className="py-3 pr-4"><button type="button" className={`btn ${variant}`}>{label}</button></td>
                  <td className="py-3 pr-4"><button type="button" className={`btn ${variant} is-hover`}>{label}</button></td>
                  <td className="py-3 pr-4"><button type="button" className={`btn ${variant} is-active`}>{label}</button></td>
                  <td className="py-3"><button type="button" className={`btn ${variant}`} disabled>{label}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-card bg-nav p-4">
          <button type="button" className="btn btn-ghost btn-on-fill">Ghost on the band</button>
          <button type="button" className="btn btn-ghost btn-on-fill is-hover">Hovered</button>
          <button type="button" className="btn btn-back">Back</button>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button variant="primary" size="sm">Small</Button>
          <Button variant="primary" size="lg">Large</Button>
          <Button
            variant="primary"
            disabled
            disabledReason="Add at least one employee before running payroll."
          >
            Disabled
          </Button>
        </div>
        <p className="mt-2 text-label text-ink3">
          The disabled one carries its reason as a required prop, not an
          optional one — an inert button with no explanation is the most common
          complaint in attendance apps.
        </p>
      </Section>

      <Section title="§4.6 — Segmented control">
        <Segmented
          label="Date range"
          value={range}
          onChange={setRange}
          options={[
            { value: "today", label: "Today" },
            { value: "week", label: "Week" },
            { value: "month", label: "Month" },
          ]}
        />
        <p className="mt-2 text-label text-ink3">
          A radiogroup, so arrow keys move between options and the browser
          announces &quot;2 of 3&quot;. The indicator translates; the row never
          repaints.
        </p>
      </Section>

      <Section title="§4.6 — Dropdown">
        <div className="flex flex-wrap items-end gap-3">
          <Dropdown
            label="Sort by"
            value={sort}
            onChange={setSort}
            className="min-w-[10rem]"
            options={[
              { value: "name", label: "Name", hint: "A to Z." },
              { value: "code", label: "Employee code", hint: "Lowest first." },
              { value: "department", label: "Department", hint: "Grouped, then by name." },
            ]}
          />
          <Dropdown
            label="Disabled"
            value="name"
            onChange={() => undefined}
            disabled
            className="min-w-[10rem]"
            options={[{ value: "name", label: "Name" }]}
          />
        </div>
        <p className="mt-2 text-label text-ink3">
          A listbox popup: focus moves into the list, arrows and type-ahead move the
          highlight, Enter chooses, Escape returns focus to the trigger. The current
          choice carries the tick; the highlighted row is the raised surface.
        </p>

        <h3 className="mb-2 mt-6 text-h2 text-brand-ink">The period filter</h3>
        <PeriodFilter
          period={period}
          onChange={setPeriod}
          today="2026-08-24"
          actions={
            <>
              <EmployeeFilter
                employees={[
                  { id: "u1", name: "Jayant Bhola", employeeCode: "EMP1000" },
                  { id: "u2", name: "Anoop Kumar", employeeCode: "EMP1001" },
                  { id: "u3", name: "Himanshu Verma", employeeCode: null },
                ]}
                selected={employees}
                onChange={setEmployees}
              />
              <StatusFilter
                selected={statuses}
                onChange={setStatuses}
                counts={{ present: 34, half_day: 12, absent: 93, leave: 1, weekend: 0, holiday: 0 }}
              />
              <OvertimeFilter active={overtime} onChange={setOvertime} count={0} />
              <GroupByFilter value={groupBy} onChange={setGroupBy} />
              <div className="hidden lg:block lg:ml-auto">
                <DownloadMenu
                  label="Download 4 records"
                  options={[
                    { key: "excel", label: "Excel (CSV)", hint: "Opens in Excel or Sheets.", onSelect: () => undefined },
                    { key: "pdf", label: "PDF", hint: "A sheet to file or hand over.", onSelect: () => undefined },
                  ]}
                />
              </div>
            </>
          }
        />
        <p className="mt-2 text-label text-ink3">
          The attendance toolbar as one row: Day, Month, Year or Custom with the field for
          that mode, then who, which kinds of day, which also ran long, and how to arrange
          them. Day and Extra are tick-box lists with a count on every row; empty means
          all. Showing <span className="tnum">{period.from}</span> to{" "}
          <span className="tnum">{period.to}</span>.
        </p>
      </Section>

      <Section title="§8.4 — Employee card">
        <p className="mb-4 max-w-3xl text-label text-ink3">
          CR80 (54 × 85.6 mm), both faces, fitted to the column; the print sheet draws
          them at true size with crop marks. Left: everything on file. Middle: no photo,
          no signature, no logo. Right: a long name and no department.
        </p>
        <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3">
          {(
            [
              ["complete", CARD_COMPLETE],
              ["bare", CARD_BARE],
              ["long", CARD_LONG],
            ] as const
          ).map(([key, card]) => (
            <div key={key} className="space-y-4">
              <FitFace className="rounded-card shadow-card">
                <EmployeeCardFront data={card} />
              </FitFace>
              <FitFace className="rounded-card shadow-card">
                <EmployeeCardBack data={card} />
              </FitFace>
            </div>
          ))}
        </div>

        <h3 className="mb-2 mt-8 text-h2 text-brand-ink">The card grid</h3>
        <p className="mb-4 max-w-3xl text-label text-ink3">
          The roster as cards: tick to select, Flip to turn one over, and download the
          ticked ones as one sheet. The first is ticked and the second is turned.
        </p>
        <EmployeeCardGrid
          employees={[CARD_COMPLETE, CARD_BARE, CARD_LONG].map((card) => card.employee)}
          context={{ company: CARD_COMPANY, signing: CARD_COMPLETE.signing }}
          error={null}
          onRetry={() => undefined}
          initialSelected={["u1"]}
          initialFlipped={["u2"]}
        />
      </Section>

      <Section title="§8.8 — Card scan">
        <p className="mb-4 max-w-3xl text-label text-ink3">
          What somebody on card scan sees instead of a punch button, and what the gate sees
          as cards go by: the latest scan large, the ones before it as a list.
        </p>
        <div className="grid gap-4 lg:grid-cols-3">
          <ScanOnlyCard liveStatus="not_started" firstIn={null} lastOut={null} workedMinutes={0} timezone={Intl.DateTimeFormat().resolvedOptions().timeZone} />
          <ScanOnlyCard
            liveStatus="live"
            firstIn={new Date("2026-03-24T03:31:00Z")}
            lastOut={null}
            workedMinutes={192}
            timezone={Intl.DateTimeFormat().resolvedOptions().timeZone}
          />
          <ScanOnlyCard
            liveStatus="checked_out"
            firstIn={new Date("2026-03-24T03:31:00Z")}
            lastOut={new Date("2026-03-24T12:33:00Z")}
            workedMinutes={522}
            timezone={Intl.DateTimeFormat().resolvedOptions().timeZone}
          />
        </div>
        <div className="mt-6 max-w-md rounded-card border border-line bg-surface p-4">
          <ScanOutcomeList
            timezone={Intl.DateTimeFormat().resolvedOptions().timeZone}
            onAllowLocation={() => undefined}
            outcomes={[
              {
                tone: "success",
                title: "Checked in 09:01 AM",
                detail: "Anoop Kumar's arrival is recorded.",
                employee: { id: "u1", name: "Anoop Kumar", employeeCode: "TN00123", photoUrl: "/icon.png" },
                at: Date.UTC(2026, 2, 24, 3, 31),
              },
              {
                tone: "error",
                title: "Not recorded",
                detail: "This company checks where the scanner is. Allow location on this device and scan the card again.",
                code: "LOCATION_REQUIRED",
                at: Date.UTC(2026, 2, 24, 3, 30),
              },
              {
                tone: "success",
                title: "Checked in 09:28 AM",
                detail: "Recorded, after the half-day cutoff, so today counts as a half day.",
                employee: { id: "u2", name: "Himanshu Verma", employeeCode: "TN00124", photoUrl: null },
                at: Date.UTC(2026, 2, 24, 3, 28),
              },
              { tone: "info", title: "Not an ID card", detail: "That code is not one of this company's cards.", at: Date.UTC(2026, 2, 24, 3, 27) },
            ]}
          />
        </div>
      </Section>

      <Section title="§9 — Employee dashboard panels">
        <div className="grid gap-6 lg:grid-cols-2">
          <TodayCard
            status={{ dayStatus: "absent", liveStatus: "not_started", firstIn: null, lastOut: null, workedMinutes: 0 }}
            notCheckedIn
            shift={{ start: "09:30", fullDayMinutes: 480, paidLeavePerMonth: 2 }}
            timezone={PREVIEW_ZONE}
          />
          <AlertsPanel
            alerts={employeeAlerts({
              today: CALENDAR_TODAY,
              notCheckedIn: true,
              pendingLeave: [{ id: "p", fromDate: "2026-03-30", toDate: "2026-03-31" }],
              decidedLeave: [{ id: "d", fromDate: "2026-03-17", toDate: "2026-03-18", status: "approved" }],
              upcomingHolidays: [{ date: "2026-03-30", name: "Company day", daysAway: 6 }],
              notices: { unread: 2, announcement: null, checkoutAsk: { workDate: "2026-03-23" } },
            })}
          />
        </div>
        <div className="mt-6">
          <Card title="Your calendar">
            <PersonalCalendar
              days={OWN_MONTH}
              today={CALENDAR_TODAY}
              timezone={PREVIEW_ZONE}
              asked={[{ fromDate: "2026-03-30", toDate: "2026-03-31" }]}
              holidays={[
                { date: "2026-04-03", name: "Good Friday", daysAway: 10 },
                { date: "2026-05-01", name: "Labour Day", daysAway: 38 },
              ]}
              onMonth={() => undefined}
            />
          </Card>
        </div>
        <div className="mt-6">
          <FeatureHub
            features={employeeFeatures({
              liveStatus: null,
              shiftStart: "09:30",
              workedMinutes: 9120,
              lateDays: 2,
              payable: "18420.00",
              unread: 2,
              nextHoliday: { date: "2026-04-03", name: "Good Friday", daysAway: 10 },
            })}
          />
        </div>
        <div className="mt-6 grid gap-6 xl:grid-cols-2">
          <Card title="Attendance for March 2026">
            <AttendanceRing
              totals={{ presentDays: 14, halfDays: 2, absentDays: 1, leaveDays: 2, paidLeaveDays: 2 }}
              lateDays={2}
              leaveAllowance={2}
            />
          </Card>
          <Card title="Hours worked each day">
            <HoursChart days={OWN_MONTH} today={CALENDAR_TODAY} fullDayMinutes={480} />
          </Card>
        </div>
      </Section>

      <Section title="§8.3 — Dashboard panels">
        <h3 className="mb-2 text-h2 text-brand-ink">The Now sheet</h3>
        <NowSheet
          now={{
            date: CALENDAR_TODAY,
            comparedTo: "2026-08-17",
            headcount: 48,
            expected: 46,
            live: 31,
            checkedIn: 34,
            checkedOut: 3,
            absent: 9,
            onLeave: 2,
            halfDay: 0,
            late: 5,
            deltas: { checkedIn: 3, checkedOut: 0, absent: 2, onLeave: 1, halfDay: -1 },
          }}
          onOpen={() => undefined}
        />
        <div className="mt-6">
          <NowSheetSkeleton />
        </div>
        <div className="mt-6">
          <EmptyRoster />
        </div>

        <div className="mt-8 grid gap-6 xl:grid-cols-2">
          <AlertsPanel alerts={ownerAlerts(NEEDS, ATTENTION, null)} />
          <AlertsPanel
            alerts={ownerAlerts(
              { pendingJoins: 0, pendingLeave: 0, lateNoReason: 0, deviceAlerts: 0, unsetSalary: null },
              { photoRequests: 0, checkoutAnswers: 0, subscriptions: null, holidays: [] },
              null,
            )}
          />
          <Card title="Latest arrivals" meta="Today">
            <LatestArrivals
              timezone={PREVIEW_ZONE}
              canOpenLive
              people={[
                { id: "1", name: "Priya Nair", department: "Sales", firstIn: "2026-03-24T04:41:00.000Z", isLate: true },
                { id: "2", name: "Himanshu Verma", department: "Floor", firstIn: "2026-03-24T03:58:00.000Z", isLate: false },
                { id: "3", name: "Meera Das", department: null, firstIn: "2026-03-24T03:52:00.000Z", isLate: false },
              ]}
            />
          </Card>
          <Card title="Top five" meta="Leaderboard">
            <TopList
              rows={[
                { userId: "1", name: "Meera Das", department: "Admin", score: 97.4, ranked: true },
                { userId: "2", name: "Himanshu Verma", department: "Floor", score: 94, ranked: true },
                { userId: "3", name: "Priya Nair", department: "Sales", score: 88.2, ranked: true },
                { userId: "4", name: "Venkata Subramaniam Ramanathan Iyer", department: "Sales", score: 81, ranked: true },
                { userId: "5", name: "Asha", department: null, score: 62.5, ranked: true },
              ]}
            />
          </Card>
        </div>

        <div className="mt-6">
          <FeatureHub
            features={ownerFeatures({
              areas: null,
              now: { headcount: 48, live: 31, late: 5 },
              workdayStart: "09:30",
              needsYou: NEEDS,
              attention: ATTENTION,
              net: "412300.50",
            })}
          />
        </div>

        <div className="mt-6">
          <Card title="Calendar · the days ahead">
            <MonthCalendar
              days={CALENDAR.map((d) => ({
                ...d,
                late: d.date < CALENDAR_TODAY ? Number(d.date.slice(-2)) % 4 : 0,
                leave: d.date === "2026-03-26" || d.date === "2026-03-27" ? 2 : d.leave,
              }))}
              timezone={PREVIEW_ZONE}
              today={CALENDAR_TODAY}
              onMonth={() => undefined}
              renewals={[
                { date: "2026-03-12", name: "Office internet", autoRenew: false },
                { date: "2026-03-27", name: "Company domain", autoRenew: false },
              ]}
              holidays={[{ date: "2026-04-03", name: "Good Friday" }]}
            />
          </Card>
        </div>

        <div className="mt-6">
          <Card title="Departments" meta="Worst first">
            <DepartmentsCard
              multiDay
              onOpen={() => undefined}
              rows={[
                { name: "Floor", headcount: 22, rate: 71, absent: 41, trend: [80, 76, null, 70, 72, 68, 74, null, 71, 69, 73, 70, 72, 71], trendTo: CALENDAR_TODAY },
                { name: "Sales", headcount: 12, rate: 92, absent: 6, trend: [95, 92, null, 90, 94, 91, 93, null, 92, 90, 95, 92, 91, 92], trendTo: CALENDAR_TODAY },
                { name: "Admin", headcount: 6, rate: 97, absent: 1, trend: [100, 100, null, 100, 83, 100, 100, null, 100, 100, 100, 100, 100, 100], trendTo: CALENDAR_TODAY },
                { name: null, headcount: 8, rate: 85, absent: 9, trend: [88, 80, null, 90, 85, 82, 88, null, 84, 86, 80, 90, 85, 85], trendTo: CALENDAR_TODAY },
              ]}
            />
          </Card>
        </div>

        <div className="mt-6 grid gap-6 xl:grid-cols-2">
          <Card title="A bad month · four staff">
            <MonthCalendar
              days={CALENDAR.map((d) => {
                if (d.isWeekOff || d.holidayName || d.date > CALENDAR_TODAY) return d;
                const dom = Number(d.date.slice(-2));
                if (d.date === CALENDAR_TODAY) return { ...d, absent: 4, leave: 0, checkedIn: 0 };
                const present = dom % 5 === 0 ? 3 : dom % 3 === 0 ? 1 : 0;
                return { ...d, present, halfDay: 0, absent: 4 - present, leave: 0 };
              })}
              timezone={Intl.DateTimeFormat().resolvedOptions().timeZone}
              today={CALENDAR_TODAY}
            />
          </Card>
          <Card title="A good month · forty staff">
            <MonthCalendar
              days={CALENDAR.map((d) => {
                if (d.isWeekOff || d.holidayName || d.date > CALENDAR_TODAY) return d;
                const dom = Number(d.date.slice(-2));
                if (d.date === CALENDAR_TODAY) return { ...d, absent: 40, leave: 0, checkedIn: 37 };
                const absent = dom % 9 === 0 ? 1 : 0;
                return { ...d, present: 40 - absent, halfDay: 0, absent, leave: 0 };
              })}
              timezone={Intl.DateTimeFormat().resolvedOptions().timeZone}
              today={CALENDAR_TODAY}
            />
          </Card>
        </div>

        <div className="mt-6">
          <Card title="The year">
            <YearCalendar days={CALENDAR} today={CALENDAR_TODAY} onPickMonth={() => undefined} />
          </Card>
        </div>

        <div className="mt-6">
          <Card title="The day">
            <DaySheet
              date={CALENDAR_TODAY}
              timezone={Intl.DateTimeFormat().resolvedOptions().timeZone}
              money
              detail={{
                date: CALENDAR_TODAY,
                isWeekOff: false,
                holidayName: null,
                holidayType: null,
                summary: { present: 3, halfDay: 1, absent: 2, leave: 1, noRecord: 0, payable: "4120.00" },
                members: [
                  { id: "1", name: "Jayant Bhola", employeeCode: "EMP1000", department: "Sales", firstIn: `${CALENDAR_TODAY}T03:32:00Z`, lastOut: null, workedMinutes: 0, dayStatus: "present", earned: "1000.00" },
                  { id: "2", name: "Anoop Kumar", employeeCode: "EMP1001", department: "Floor", firstIn: `${CALENDAR_TODAY}T04:48:00Z`, lastOut: null, workedMinutes: 0, dayStatus: "present", isLate: true, earned: "900.00" },
                  { id: "3", name: "Himanshu Verma", employeeCode: "EMP1002", department: "Floor", firstIn: `${CALENDAR_TODAY}T03:40:00Z`, lastOut: null, workedMinutes: 0, dayStatus: "present", earned: "1100.00" },
                  { id: "4", name: "Priya Singh", employeeCode: "EMP1003", department: "Admin", firstIn: `${CALENDAR_TODAY}T07:10:00Z`, lastOut: null, workedMinutes: 0, dayStatus: "half_day", earned: "520.00" },
                  { id: "5", name: "Ram", employeeCode: "EMP1004", department: "Floor", firstIn: null, lastOut: null, workedMinutes: 0, dayStatus: "absent", earned: null },
                  { id: "6", name: "John", employeeCode: "EMP1005", department: null, firstIn: null, lastOut: null, workedMinutes: 0, dayStatus: null, unrecorded: "absent", earned: null },
                  { id: "7", name: "Meena", employeeCode: "EMP1006", department: "Sales", firstIn: null, lastOut: null, workedMinutes: 0, dayStatus: "leave", earned: null },
                ],
              }}
            />
          </Card>
        </div>
      </Section>

      <Section title="§4.2 — KPI tiles">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <KpiTile
            label="Present today"
            value="42"
            delta={{ value: "+3", direction: "up" }}
            onClick={() => setDrawer(true)}
          />
          <KpiTile
            label="Absent"
            value="5"
            delta={{ value: "-2", direction: "down" }}
            onClick={() => setDrawer(true)}
          />
          <KpiTile label="On leave" value="3" />
          <KpiSkeleton />
        </div>
        <p className="mt-2 text-label text-ink3">
          Hover lifts 1px over 120ms and returns in 80ms — transform and shadow
          only, never width or height. Fourth tile is the loading state: a
          skeleton the shape of the real thing, never a spinner.
        </p>
      </Section>

      <Section title="§4 — Card, fields, skeletons, empty and error">
        <div className="grid gap-4 lg:grid-cols-3">
          <Card
            title="Loaded"
            actions={<Button variant="secondary">Edit</Button>}
          >
            <dl className="space-y-2">
              <Field label="Monthly salary" value="₹ 48,000" />
              <Field label="Working days" value="26" />
              <Field label="Half days" value="2" />
            </dl>
          </Card>

          <Card title="Loading">
            <div className="space-y-3">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          </Card>

          <Card title="Empty">
            <p className="text-body text-ink2">No punches recorded yet.</p>
            <p className="mt-1 text-label text-ink3">
              They will appear here the moment someone checks in.
            </p>
            <Button variant="primary" className="mt-4">
              Add an employee
            </Button>
          </Card>
        </div>

        <Card title="Error" className="mt-4">
          <p role="alert" className="text-body text-leave">
            Could not reach the server. Nothing has been lost — punches made on
            this device are saved and will sync.
          </p>
          <Button variant="secondary" className="mt-3">
            Retry
          </Button>
        </Card>
      </Section>

      <Section title="§4 — Drawer and toasts">
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => setDrawer(true)}>Open drawer</Button>
          <Button
            variant="secondary"
            onClick={() => toast.show("Saved.", "success")}
          >
            Success toast
          </Button>
          <Button
            variant="secondary"
            onClick={() => toast.show("Working…", "info")}
          >
            Info toast
          </Button>
          <Button
            variant="secondary"
            onClick={() => toast.show("Could not save that.", "error")}
          >
            Error toast
          </Button>
        </div>
        <p className="mt-2 text-label text-ink3">
          Bottom sheet under 640px, right-hand sheet above it. Escape closes,
          Tab is trapped, focus returns to whatever opened it.
        </p>

        <Drawer
          open={drawer}
          onClose={() => setDrawer(false)}
          title="Present today"
          footer={
            <Button className="w-full" onClick={() => setDrawer(false)}>
              Close
            </Button>
          }
        >
          <ul className="divide-y divide-line">
            {["Anil Kumar", "Priya Nair", "Rahul Sethi", "Meera Das"].map(
              (n, i) => (
                <li
                  key={n}
                  className="flex items-center justify-between gap-4 py-3"
                >
                  <span className="text-body text-ink">{n}</span>
                  <StatusChip
                    status={i === 3 ? "half_day" : "present"}
                    showLabel={false}
                  />
                </li>
              ),
            )}
          </ul>
        </Drawer>
      </Section>

      <Section title="§4.4 — Attendance table">
        <p className="mb-3 text-body text-ink2">
          Below 768px this is the same rows as stacked cards, not a
          horizontally-scrolling table — narrow the window. The corrected row is
          tinted rather than badged, because an owner scanning a column finds a
          tint faster than a marker.
        </p>
        <AttendanceTable
          rows={ROWS}
          formatTime={(iso) => (iso ? iso.slice(11, 16) : "—")}
          onCorrect={() => {}}
          // The eye opens evidence for a punch, which is a different record from the
          // day row — a real caller fetches it by row id. Cycled here so the gallery
          // shows all three shapes from the table.
          onInspect={(row) =>
            setEvidence(
              row.dayStatus === "absent"
                ? EVIDENCE.expired
                : row.dayStatus === "leave"
                  ? EVIDENCE.flagged
                  : EVIDENCE.clean,
            )
          }
        />
        <h3 className="mb-2 mt-6 text-h2 text-brand-ink">Empty</h3>
        <AttendanceTable rows={[]} formatTime={() => "—"} />
        <EyeDialog evidence={evidence} onClose={() => setEvidence(null)} />
      </Section>

      <Section title="§4.4 — EyeDialog states">
        <div className="flex flex-wrap gap-3">
          <Button
            variant="secondary"
            onClick={() => setEvidence(EVIDENCE.clean)}
          >
            Photo present, inside
          </Button>
          <Button
            variant="secondary"
            onClick={() => setEvidence(EVIDENCE.expired)}
          >
            Photo expired
          </Button>
          <Button
            variant="secondary"
            onClick={() => setEvidence(EVIDENCE.flagged)}
          >
            Outside, flagged
          </Button>
        </div>
        <p className="mt-2 text-label text-ink3">
          A missing photo is the NORMAL state past the retention window, so it
          reads as the system working rather than as evidence going missing.
        </p>
      </Section>

      <Section title="§6.2 — Geofence card">
        <div className="grid gap-4 lg:grid-cols-3">
          <GeofenceCard
            officeName="Head office"
            radiusMetres={100}
            distanceMetres={38}
            accuracyMetres={12}
          />
          <GeofenceCard
            officeName="Head office"
            radiusMetres={100}
            distanceMetres={340}
            accuracyMetres={18}
          />
          <GeofenceCard
            officeName="Head office"
            radiusMetres={100}
            distanceMetres={null}
            accuracyMetres={null}
          />
        </div>
        <div className="mt-4 lg:w-1/3">
          <GeofenceCard
            officeName="Head office"
            radiusMetres={40}
            distanceMetres={22}
            accuracyMetres={140}
          />
        </div>
        <p className="mt-2 text-label text-ink3">
          The last one has an error bar wider than the radius — it cannot decide
          the question either way, and says so rather than letting the reader
          conclude the app is lying about where they are standing.
        </p>
      </Section>

      <Section title="§4.5 — Month calendar">
        <div className="rounded-card border border-line/60 bg-surface p-5 shadow-card">
          {/*
            The gallery has no company row to read a zone from, and hardcoding one is
            banned for the reason the lint rule gives — it is right for every IST
            customer and wrong for the first who is not. The viewer's own zone is the
            honest stand-in here; the real calendar is always passed company.timezone.
          */}
          <MonthCalendar
            days={CALENDAR}
            timezone={Intl.DateTimeFormat().resolvedOptions().timeZone}
            today={CALENDAR_TODAY}
          />
        </div>
      </Section>

      <Section title="§1.1 — Contrast pairs">
        <p className="mb-3 text-body text-ink2">
          Left column is the -soft fill; right is the text-safe sibling on the
          same fill. Never render text or a 1px stroke in a -soft value — there
          is an ESLint rule.
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          {(
            [
              ["present", "bg-present-soft/18", "text-present"],
              ["half", "bg-half-soft/18", "text-half"],
              ["absent", "bg-absent-soft/18", "text-absent"],
              ["leave", "bg-leave-soft/18", "text-leave"],
            ] as const
          ).map(([name, bg, fg]) => (
            <div key={name} className={`rounded-ctl px-4 py-3 ${bg}`}>
              <span className={`text-body font-medium ${fg}`}>
                {name} — text at AA on this fill
              </span>
            </div>
          ))}
        </div>
      </Section>

      <Section title="§4.5 — Week-off hatch">
        <div className="flex gap-2">
          <div className="hatch flex aspect-square w-16 items-center justify-center rounded-ctl bg-weekoff/18 text-label text-ink2">
            W
          </div>
          <div className="flex aspect-square w-16 items-center justify-center rounded-ctl bg-present-soft/18 text-label text-present">
            P
          </div>
          <div className="flex aspect-square w-16 items-center justify-center rounded-ctl bg-absent-soft/18 text-label text-absent">
            A
          </div>
        </div>
        <p className="mt-2 text-label text-ink3">
          The hatch means the week-off survives greyscale printing, which is how
          most of these calendars end up being read.
        </p>
      </Section>

      <Section title="Letters — the ten designs">
        <p className="mb-4 text-body text-ink2">
          One letter, drawn ten ways. The designs are fixed; everything in them — the
          name, the address, the wording, the signature and the stamp — is the
          company&rsquo;s own. Pick one to see both of its pages at full width.
        </p>
        <LetterDesignGallery
          letter={SAMPLE_LETTER}
          selected={letterDesign}
          onSelect={setLetterDesign}
        />
        <div className="mx-auto mt-6 max-w-3xl overflow-hidden rounded-card border border-line bg-raised p-3 sm:p-5">
          <ScaledLetter>
            <LetterDocument {...SAMPLE_LETTER} design={letterDesign} />
          </ScaledLetter>
        </div>
      </Section>
    </main>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mb-12 border-t border-line pt-6">
      <h2 className="mb-4 text-h1 text-brand-ink">{title}</h2>
      {children}
    </section>
  );
}
