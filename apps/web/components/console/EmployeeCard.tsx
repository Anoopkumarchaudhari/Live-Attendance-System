"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { authedFetch } from "../../lib/useApi";
import { whenLogoReady } from "../../lib/print";
import {
  addressLinesOf,
  cardLines,
  cardPages,
  code128,
  consoleLink,
  guidelinesFor,
  initialsOf,
  type CardAddress,
  type CardEmployee,
} from "../../lib/employeeCard";
import { Drawer } from "../ui/Drawer";
import { Button } from "../ui/primitives";
import { PrintSheet } from "./PrintSheet";

/**
 * §8.4 — the employee ID card: a CR80 card (54 × 85.6 mm, portrait), front and back,
 * previewed to fit and printed at true size on one A4 sheet to be laminated.
 *
 * MILLIMETRES, NOT PIXELS. A card is a physical object, and the one thing the print
 * must get right is its size — so every dimension on a face is written in mm and the
 * preview SCALES the real face rather than drawing a second, approximate one. What is
 * on screen is what comes out of the printer.
 *
 * PAPER IS WHITE ON BOTH THEMES. The faces sit in a `.paper` scope (globals.css) that
 * pins the light palette, because a dark-mode ID card is a card nobody could laminate.
 *
 * Everything printed comes from one endpoint; nothing here is typed in. The QR code
 * sends a phone to this person in the console, behind a sign-in — it is a shortcut, not
 * a verification, and the caption says so.
 */

export interface CardData {
  employee: CardEmployee & { status: string; photoUrl: string | null };
  company: {
    name: string;
    companyCode: string;
    logoUrl: string | null;
    address: CardAddress;
  };
  signing: {
    signatoryName: string | null;
    signatoryTitle: string | null;
    signatureUrl: string | null;
  };
}

/** CR80, portrait. */
const CARD_W = 54;
const CARD_H = 85.6;
/** CSS millimetres per pixel at the reference 96dpi. */
const PX_PER_MM = 96 / 25.4;

const face = {
  width: `${CARD_W}mm`,
  height: `${CARD_H}mm`,
} as const;

// ---------------------------------------------------------------------------
// The two faces
// ---------------------------------------------------------------------------

export function EmployeeCardFront({ data }: { data: CardData }) {
  const { employee, company, signing } = data;
  const lines = cardLines(employee);
  /*
   * The QR carries the site's own origin, which only the browser knows. Read after
   * mount rather than branched on `window`, so the server and the first client render
   * agree and the code fills in a frame later.
   */
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const link = consoleLink(employee.id, origin);

  return (
    <div
      className="paper paper-face relative overflow-hidden bg-surface font-sans text-ink"
      style={{ ...face, borderRadius: "3mm" }}
      aria-label={`Employee card, front: ${employee.name}`}
    >
      {/* The band: navy, with a soft diagonal lower edge in the brand blue. */}
      <div className="absolute inset-x-0 top-0 bg-brand-band" style={{ height: "22mm" }} />
      <div
        aria-hidden="true"
        className="absolute inset-x-0 bg-brand/40"
        style={{ top: "19mm", height: "6mm", clipPath: "polygon(0 0, 100% 40%, 100% 100%, 0 100%)" }}
      />
      <div
        aria-hidden="true"
        className="absolute inset-x-0 bg-surface"
        style={{ top: "22mm", height: "6mm", clipPath: "polygon(0 0, 100% 60%, 100% 100%, 0 100%)" }}
      />

      <Wordmark company={company} />

      {/* The photo overlaps the band's lower edge by 8 mm. */}
      <div
        className="absolute left-1/2 -translate-x-1/2 overflow-hidden rounded-ctl bg-brand-wash"
        style={{ top: "12.5mm", width: "23mm", height: "26mm", border: "1mm solid rgb(var(--surface))" }}
      >
        {employee.photoUrl ? (
          <img src={employee.photoUrl} alt="" className="h-full w-full object-cover" />
        ) : (
          <span
            className="flex h-full w-full items-center justify-center font-display font-bold text-brand-ink"
            style={{ fontSize: "20pt" }}
          >
            {initialsOf(employee.name)}
          </span>
        )}
      </div>

      {/*
       * EVERYTHING UNDER THE PHOTO IS ONE COLUMN: the name block at the top, the lines
       * in the middle, the footer pinned to the bottom. Absolute offsets for each used
       * to collide the moment a label wrapped; a column cannot overlap itself, and the
       * middle clips rather than runs into the signature if a company's email is a
       * paragraph long.
       */}
      <div
        className="absolute inset-x-0 flex flex-col"
        style={{ top: "40mm", bottom: "3mm", paddingInline: "4mm", paddingBottom: "1.2mm" }}
      >
        <div className="text-center">
          <p
            className="font-display font-bold leading-none text-ink"
            style={{ fontSize: employee.name.length > 22 ? "12pt" : "16pt" }}
          >
            {employee.name}
          </p>
          <p className="leading-tight" style={{ fontSize: "8.5pt", marginTop: "0.6mm" }}>
            {employee.department ? (
              <span className="font-medium text-brand-ink">{employee.department}</span>
            ) : (
              <span className="text-ink3">{company.name}</span>
            )}
          </p>
        </div>

        <dl
          className="grid min-h-0 flex-1 content-start overflow-hidden"
          style={{ marginTop: "1.6mm", gridTemplateColumns: "14mm minmax(0, 1fr)", rowGap: "0.7mm", columnGap: "1.5mm" }}
        >
          {lines.map((line) => (
            <div key={line.label} className="contents">
              <dt
                className="whitespace-nowrap font-mono uppercase text-ink3"
                style={{ fontSize: "5.6pt", lineHeight: "7pt", letterSpacing: "0.04em" }}
              >
                {line.label}
              </dt>
              <dd
                className="tnum break-all text-ink"
                style={{ fontSize: "6.5pt", lineHeight: "7pt", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}
              >
                {line.value}
              </dd>
            </div>
          ))}
        </dl>

        {/* Footer: the QR at the left, the signature at the right. */}
        <div className="flex items-end justify-between" style={{ marginTop: "1.2mm" }}>
          <div className="flex items-end" style={{ gap: "1.5mm" }}>
            <QrSvg text={link} size="10mm" />
            <p className="text-ink3" style={{ fontSize: "5.6pt", lineHeight: "6.6pt", maxWidth: "11mm" }}>
              Scan to open in the console
            </p>
          </div>
          <div className="text-center" style={{ width: "18mm" }}>
            <div className="flex items-end justify-center" style={{ height: "5mm" }}>
              {signing.signatureUrl && (
                <img src={signing.signatureUrl} alt="" className="max-h-full max-w-full object-contain" />
              )}
            </div>
            <div className="border-t border-line" style={{ marginTop: "0.5mm", paddingTop: "0.6mm" }}>
              <p className="truncate font-medium text-ink" style={{ fontSize: "5.8pt", lineHeight: "7pt" }}>
                {signing.signatoryName ?? "Authorised signatory"}
              </p>
              <p className="truncate text-ink3" style={{ fontSize: "5.6pt", lineHeight: "6.5pt" }}>
                {signing.signatoryName ? (signing.signatoryTitle ?? "Authorised signatory") : "\u00a0"}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* The strip along the bottom, with the accent notch echoing the band. */}
      <div aria-hidden="true" className="absolute inset-x-0 bottom-0 bg-brand" style={{ height: "3mm" }} />
      <div
        aria-hidden="true"
        className="absolute bottom-0 bg-accent"
        style={{ right: "18mm", width: "10mm", height: "3mm", clipPath: "polygon(30% 0, 100% 0, 70% 100%, 0 100%)" }}
      />
    </div>
  );
}

export function EmployeeCardBack({ data }: { data: CardData }) {
  const { employee, company } = data;
  const lines = addressLinesOf(company.address);
  const code = employee.employeeCode ?? company.companyCode;

  return (
    <div
      className="paper paper-face relative overflow-hidden bg-surface font-sans text-ink"
      style={{ ...face, borderRadius: "3mm" }}
      aria-label={`Employee card, back: ${employee.name}`}
    >
      <div className="absolute inset-x-0 top-0 bg-brand-band" style={{ height: "49mm" }} />
      <Wordmark company={company} words />

      <div className="absolute inset-x-0" style={{ top: "14mm", paddingInline: "4mm" }}>
        <p
          className="flex items-center font-display font-semibold uppercase tracking-wide text-white"
          style={{ fontSize: "9pt", gap: "2mm" }}
        >
          Company guidelines
          <span aria-hidden="true" className="h-px flex-1 bg-white/40" />
        </p>
        <ul className="text-white/85" style={{ marginTop: "1.2mm", fontSize: "6pt", lineHeight: "7.2pt" }}>
          {guidelinesFor(company.name).map((line, index) => (
            <li key={line} className="flex items-start" style={{ gap: "1.8mm", marginTop: index === 0 ? 0 : "1mm" }}>
              <GuidelineIcon index={index} />
              <span>{line}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* The barcode of the employee code, and the code in words under it. */}
      <div className="absolute inset-x-0 text-center" style={{ top: "52.5mm", paddingInline: "7mm" }}>
        <Barcode value={code} />
        <p className="tnum font-mono tracking-[0.2em] text-ink" style={{ fontSize: "8pt", marginTop: "1mm" }}>
          {code}
        </p>
      </div>

      <div className="absolute inset-x-0 flex items-start" style={{ top: "68.5mm", paddingInline: "4mm", gap: "2mm", paddingRight: "12mm" }}>
        <PinIcon />
        <div className="min-w-0">
          <p className="truncate font-semibold text-ink" style={{ fontSize: "7.5pt", lineHeight: "9pt" }}>
            {company.name}
          </p>
          {lines.map((line) => (
            <p key={line} className="truncate text-ink2" style={{ fontSize: "6.5pt", lineHeight: "8pt" }}>
              {line}
            </p>
          ))}
        </div>
      </div>

      {/* Faint shapes at the lower right, never behind text. */}
      <div aria-hidden="true" className="absolute bg-brand-wash" style={{ right: "-5mm", bottom: "-7mm", width: "14mm", height: "14mm", borderRadius: "3mm", transform: "rotate(30deg)", opacity: 0.7 }} />
      <div aria-hidden="true" className="absolute bg-brand-wash" style={{ right: "3mm", bottom: "-10mm", width: "12mm", height: "12mm", borderRadius: "3mm", transform: "rotate(30deg)", opacity: 0.5 }} />
    </div>
  );
}

/** The logo and the company's name on the band; the back adds three words. */
function Wordmark({ company, words = false }: { company: CardData["company"]; words?: boolean }) {
  return (
    <div className="absolute inset-x-0 top-0 flex items-start justify-between" style={{ padding: "4mm 4mm 0" }}>
      <div className="flex items-center" style={{ gap: "2mm" }}>
        {company.logoUrl && (
          <span className="flex items-center justify-center rounded-[1mm] bg-white" style={{ height: "7mm", width: "7mm", padding: "0.6mm" }}>
            <img src={company.logoUrl} alt="" className="h-full w-full object-contain" />
          </span>
        )}
        <span
          className="font-display font-semibold uppercase leading-none text-white"
          style={{ fontSize: company.name.length > 18 ? "9pt" : "11pt", letterSpacing: "0.04em", maxWidth: words ? "26mm" : "30mm" }}
        >
          {company.name}
        </span>
      </div>
      {words && (
        <p
          className="text-right font-mono uppercase text-white/80"
          style={{ fontSize: "5.6pt", lineHeight: "7.5pt", letterSpacing: "0.2em" }}
        >
          Punch
          <br />
          Verify
          <br />
          Pay
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The codes and the icons
// ---------------------------------------------------------------------------

/** Code 128B as one SVG: a rect per bar, the quiet zone left to the margins. */
function Barcode({ value }: { value: string }) {
  const { widths, modules } = code128(value);
  const bars: { x: number; w: number }[] = [];
  let x = 0;
  widths.forEach((width, index) => {
    if (index % 2 === 0) bars.push({ x, w: width });
    x += width;
  });
  return (
    <svg
      aria-label={`Barcode ${value}`}
      role="img"
      viewBox={`0 0 ${modules} 30`}
      preserveAspectRatio="none"
      className="block w-full"
      style={{ height: "10mm" }}
    >
      {bars.map((bar, index) => (
        <rect key={index} x={bar.x} y="0" width={bar.w} height="30" fill="rgb(var(--ink))" />
      ))}
    </svg>
  );
}

/**
 * The QR code, drawn from the module matrix rather than an image: one rect per run of
 * dark modules in a row, so a 29-module symbol is a few dozen nodes rather than 841.
 */
function QrSvg({ text, size }: { text: string; size: string }) {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const n = qr.modules.size;
  const runs: { x: number; y: number; w: number }[] = [];
  for (let y = 0; y < n; y += 1) {
    let start = -1;
    for (let x = 0; x <= n; x += 1) {
      const dark = x < n && qr.modules.get(y, x) === 1;
      if (dark && start < 0) start = x;
      if (!dark && start >= 0) {
        runs.push({ x: start, y, w: x - start });
        start = -1;
      }
    }
  }
  return (
    <svg
      aria-label="QR code: this person in the console"
      role="img"
      viewBox={`0 0 ${n} ${n}`}
      shapeRendering="crispEdges"
      className="block shrink-0"
      style={{ width: size, height: size }}
    >
      <rect x="0" y="0" width={n} height={n} fill="rgb(var(--surface))" />
      {runs.map((run, index) => (
        <rect key={index} x={run.x} y={run.y} width={run.w} height="1" fill="rgb(var(--ink))" />
      ))}
    </svg>
  );
}

const ICON_PATHS = [
  // card
  "M2 4.5h12v8H2z M4 7h3M4 9.5h5",
  // shield
  "M8 2l5 2v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z",
  // lock
  "M4 7h8v7H4z M6 7V5a2 2 0 0 1 4 0v2",
  // laptop
  "M3 4h10v7H3z M1.5 12.5h13",
  // info
  "M8 2a6 6 0 1 1 0 12A6 6 0 0 1 8 2z M8 7v4M8 5h.01",
] as const;

function GuidelineIcon({ index }: { index: number }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="shrink-0 text-white" style={{ width: "4mm", height: "4mm", marginTop: "0.2mm" }}>
      <path d={ICON_PATHS[index % ICON_PATHS.length] ?? ""} fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PinIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="shrink-0 text-brand-ink" style={{ width: "4mm", height: "4mm" }}>
      <path d="M8 14s-4.5-4.2-4.5-7.5a4.5 4.5 0 0 1 9 0C12.5 9.8 8 14 8 14z M8 8a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Fitting a face into the space it has
// ---------------------------------------------------------------------------

/**
 * Scales a true-size face to the width it is given, the way ScaledLetter fits a sheet:
 * the transform is read from the container, never from the scaled element, so measuring
 * cannot feed the scale back into itself.
 */
export function FitFace({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  const outer = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState<number | null>(null);

  useLayoutEffect(() => {
    const frame = outer.current;
    if (!frame) return;
    const measure = () => setScale(frame.clientWidth / (CARD_W * PX_PER_MM));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={outer}
      className={`relative w-full overflow-hidden ${className}`}
      style={{ aspectRatio: `${CARD_W} / ${CARD_H}` }}
    >
      <div
        className="absolute left-0 top-0 origin-top-left"
        style={{ transform: `scale(${scale ?? 1})`, visibility: scale ? "visible" : "hidden" }}
      >
        {children}
      </div>
    </div>
  );
}

/** A face-shaped placeholder while the card loads. */
function FaceSkeleton() {
  return (
    <div className="skeleton w-full rounded-card bg-line/25" style={{ aspectRatio: `${CARD_W} / ${CARD_H}` }} aria-hidden="true" />
  );
}

// ---------------------------------------------------------------------------
// The dialog
// ---------------------------------------------------------------------------

/**
 * Opens on a person, fetches their card, shows both faces to fit, and prints them at
 * true size on one A4 sheet with crop marks.
 */
export function EmployeeCardDialog({
  employee,
  onClose,
}: {
  employee: { id: string; name: string } | null;
  onClose: () => void;
}) {
  const [data, setData] = useState<CardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!employee) return;
    setData(null);
    setError(null);
    let cancelled = false;
    void authedFetch<CardData>(`/owner/employees/${employee.id}/card`)
      .then((result) => {
        if (!cancelled) setData(result);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load the card.");
      });
    return () => {
      cancelled = true;
    };
  }, [employee, attempt]);

  const print = async () => {
    if (!data) return;
    setPrinting(true);
    // The three images must be in before the sheet is rasterised, or the printer gets a
    // card with a blank photo. Each waits at most three seconds.
    await Promise.all([
      whenLogoReady(data.employee.photoUrl),
      whenLogoReady(data.company.logoUrl),
      whenLogoReady(data.signing.signatureUrl),
    ]);
    setPrinting(false);
    window.print();
  };

  return (
    <>
      <Drawer
        open={employee !== null}
        onClose={onClose}
        title={employee ? `${employee.name} · ID card` : ""}
        footer={
          <div className="flex gap-2">
            <Button variant="secondary" className="flex-1" onClick={onClose}>
              Close
            </Button>
            <Button
              className="flex-1"
              onClick={() => void print()}
              disabled={!data || printing}
              disabledReason={printing ? "Getting the images ready…" : "The card is still loading."}
            >
              {printing ? "Preparing…" : "Print / Save PDF"}
            </Button>
          </div>
        }
      >
        {error && (
          <div className="space-y-3">
            <p role="alert" className="text-body text-absent">
              {error}
            </p>
            <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </Button>
          </div>
        )}

        {!error && (
          <div className="space-y-5">
            <p className="text-label text-ink3">
              Both faces at the size they print — 54 × 85.6 mm, the size of a bank card. Print to
              paper or save as a PDF, then cut along the marks and laminate.
            </p>
            <div className="mx-auto w-full max-w-[280px] space-y-5">
              <FaceOrSkeleton data={data} side="front" />
              <FaceOrSkeleton data={data} side="back" />
            </div>
          </div>
        )}
      </Drawer>

      {/* The print sheet: both faces at true size, crop marks around each. */}
      {data && (
        <PrintSheet>
          <CardSheet cards={[data]} />
        </PrintSheet>
      )}
    </>
  );
}

function FaceOrSkeleton({ data, side }: { data: CardData | null; side: "front" | "back" }) {
  if (!data) return <FaceSkeleton />;
  return (
    <FitFace className="rounded-card shadow-card">
      {side === "front" ? <EmployeeCardFront data={data} /> : <EmployeeCardBack data={data} />}
    </FitFace>
  );
}

/**
 * THE PRINTED SHEET, for one card or fifty: A4 portrait, each person a row of two faces
 * with crop marks, two people to a page. One component serves the single-card dialog and
 * the grid's download, so the two can never print differently.
 */
export function CardSheet({ cards }: { cards: readonly CardData[] }) {
  const pages = cardPages(cards, 2);
  return (
    <>
      <style>{"@media print { @page { size: A4 portrait; margin: 12mm; } }"}</style>
      <div className="paper">
        {pages.map((page, index) => (
          <div
            key={index}
            style={{ breakAfter: index < pages.length - 1 ? "page" : "auto" }}
          >
            {page.map((card) => (
              <div
                key={card.employee.id}
                style={{ display: "flex", gap: "14mm", padding: "6mm", breakInside: "avoid" }}
              >
                <CropMarked>
                  <EmployeeCardFront data={card} />
                </CropMarked>
                <CropMarked>
                  <EmployeeCardBack data={card} />
                </CropMarked>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

/**
 * A card that turns over. Both faces are rendered and scaled to the column, the back
 * pre-turned behind the front; the flip is a 280ms rotation of the pair, and under
 * reduced motion it is a swap. The faces are not buttons here — the Flip control beside
 * the card is — so a tick box and a turn never fight over a tap.
 */
export function FlipCard({
  data,
  flipped,
  className = "",
}: {
  data: CardData;
  flipped: boolean;
  className?: string;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState<number | null>(null);

  useLayoutEffect(() => {
    const frame = outer.current;
    if (!frame) return;
    const measure = () => setScale(frame.clientWidth / (CARD_W * PX_PER_MM));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  const face = {
    transform: `scale(${scale ?? 1})`,
    visibility: scale ? "visible" : "hidden",
  } as const;

  return (
    <div
      ref={outer}
      className={`flip-card relative w-full ${className}`}
      style={{ aspectRatio: `${CARD_W} / ${CARD_H}` }}
    >
      <div className={`flip-inner absolute inset-0 ${flipped ? "is-flipped" : ""}`}>
        <div className="flip-face absolute inset-0 overflow-hidden rounded-card" aria-hidden={flipped}>
          <div className="absolute left-0 top-0 origin-top-left" style={face}>
            <EmployeeCardFront data={data} />
          </div>
        </div>
        <div className="flip-face flip-back absolute inset-0 overflow-hidden rounded-card" aria-hidden={!flipped}>
          <div className="absolute left-0 top-0 origin-top-left" style={face}>
            <EmployeeCardBack data={data} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** 3 mm crop marks at each corner, 2 mm clear of the card so a cut never touches them. */
function CropMarked({ children }: { children: React.ReactNode }) {
  const mark = "absolute bg-ink";
  const gap = "2mm";
  const len = "3mm";
  return (
    <div className="relative" style={{ margin: "5mm" }}>
      {children}
      {/* top-left */}
      <span className={mark} style={{ left: `calc(-${gap} - ${len})`, top: `calc(-${gap})`, width: len, height: "0.2mm" }} />
      <span className={mark} style={{ left: `calc(-${gap})`, top: `calc(-${gap} - ${len})`, width: "0.2mm", height: len }} />
      {/* top-right */}
      <span className={mark} style={{ right: `calc(-${gap} - ${len})`, top: `calc(-${gap})`, width: len, height: "0.2mm" }} />
      <span className={mark} style={{ right: `calc(-${gap})`, top: `calc(-${gap} - ${len})`, width: "0.2mm", height: len }} />
      {/* bottom-left */}
      <span className={mark} style={{ left: `calc(-${gap} - ${len})`, bottom: `calc(-${gap})`, width: len, height: "0.2mm" }} />
      <span className={mark} style={{ left: `calc(-${gap})`, bottom: `calc(-${gap} - ${len})`, width: "0.2mm", height: len }} />
      {/* bottom-right */}
      <span className={mark} style={{ right: `calc(-${gap} - ${len})`, bottom: `calc(-${gap})`, width: len, height: "0.2mm" }} />
      <span className={mark} style={{ right: `calc(-${gap})`, bottom: `calc(-${gap} - ${len})`, width: "0.2mm", height: len }} />
    </div>
  );
}
