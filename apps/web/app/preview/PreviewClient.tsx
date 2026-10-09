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
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary">Primary</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="checkin">Check in</Button>
          <Button variant="checkout">Check out</Button>
          <Button variant="leave">Reject</Button>
          <Button variant="warn">Deactivate</Button>
          <Button variant="success">Approve</Button>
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
