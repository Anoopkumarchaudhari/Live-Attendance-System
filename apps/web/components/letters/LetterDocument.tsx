'use client';

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { leadLine, pageFit, type FilledPage, type LetterLetterhead } from '../../lib/letters';

/**
 * A letter, as it goes on paper — and the ten designs it can be drawn in.
 *
 * PRINTED, NOT GENERATED, exactly as the payslip is (see PayslipDocument): the browser's
 * own "Save as PDF" is the download, so there is no PDF library in the bundle and no
 * second renderer that could lay a letter out differently from the preview the owner
 * approved. The preview IS this component, scaled down.
 *
 * THE DESIGNS ARE FIXED, AND THERE ARE TEN. A company chooses one; nothing a company can
 * save changes one. That is why they are code and not data: `design` arrives as a number
 * between 1 and 10 (enforced by the API and by a CHECK in 0029) and everything a design
 * IS — its colour, its face, where the logo sits — lives in this file. What makes a
 * design the company's own is what is drawn INTO it: their logo, their name, their words.
 *
 * MILLIMETRES AND POINTS, not pixels and rems. This is a sheet of A4, and the one thing
 * it must do is come out of a printer the size it was designed at — whatever the font
 * size of the console around it. Geometry that is inline here is the design; the sheet's
 * own size and its page breaks are in globals.css, where the print rules can reach them.
 *
 * INLINE STYLES FOR COLOUR, deliberately. The values come from a table indexed by a
 * number, and Tailwind cannot generate a class for a colour it only meets at run time.
 */

type Layout =
  | 'classic'
  | 'band'
  | 'rail'
  | 'minimal'
  | 'corporate'
  | 'framed'
  | 'block'
  | 'split'
  | 'watermark'
  | 'ribbon';

type HeadingStyle = 'centred' | 'underline' | 'bar' | 'plain' | 'boxed';

interface Design {
  id: number;
  name: string;
  /** One line under the name in the gallery — what the design is like, not what it is for. */
  blurb: string;
  layout: Layout;
  heading: HeadingStyle;
  font: string;
  accent: string;
  /** A pale wash of the accent, for panels and rules that must not shout. */
  tint: string;
  ink: string;
  muted: string;
  /** The writing area's side margins, in mm: [left, right]. */
  margin: [number, number];
}

const SERIF = 'Georgia, "Times New Roman", Times, serif';
const BOOK = '"Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif';
const SANS = '"Segoe UI", "Helvetica Neue", Arial, sans-serif';

const DESIGNS: readonly Design[] = [
  {
    id: 1,
    name: 'Classic',
    blurb: 'Centred letterhead, serif, a double rule.',
    layout: 'classic',
    heading: 'centred',
    font: SERIF,
    accent: '#1e3a5f',
    tint: '#e8eef5',
    ink: '#1a2330',
    muted: '#5b6877',
    margin: [20, 20],
  },
  {
    id: 2,
    name: 'Band',
    blurb: 'A solid colour band across the top.',
    layout: 'band',
    heading: 'underline',
    font: SANS,
    accent: '#0f766e',
    tint: '#d5f3ef',
    ink: '#142524',
    muted: '#566b69',
    margin: [18, 18],
  },
  {
    id: 3,
    name: 'Side rail',
    blurb: 'A coloured rail down the left edge.',
    layout: 'rail',
    heading: 'bar',
    font: SANS,
    accent: '#3730a3',
    tint: '#e4e3f8',
    ink: '#1b1a3a',
    muted: '#5f5d80',
    margin: [30, 18],
  },
  {
    id: 4,
    name: 'Minimal',
    blurb: 'Black and white, a hairline, plenty of space.',
    layout: 'minimal',
    heading: 'plain',
    font: SANS,
    accent: '#111111',
    tint: '#ededed',
    ink: '#111111',
    muted: '#6b6b6b',
    margin: [22, 22],
  },
  {
    id: 5,
    name: 'Corporate',
    blurb: 'Logo left, contact details right, a firm rule.',
    layout: 'corporate',
    heading: 'bar',
    font: SANS,
    accent: '#9f1239',
    tint: '#fbe4ea',
    ink: '#24141a',
    muted: '#6f5a61',
    margin: [18, 18],
  },
  {
    id: 6,
    name: 'Framed',
    blurb: 'A fine double border around the whole page.',
    layout: 'framed',
    heading: 'centred',
    font: BOOK,
    accent: '#7c5e2a',
    tint: '#f3ecdd',
    ink: '#2a2317',
    muted: '#6f6552',
    margin: [25, 25],
  },
  {
    id: 7,
    name: 'Bold',
    blurb: 'A dark header block with an amber stripe.',
    layout: 'block',
    heading: 'underline',
    font: SANS,
    accent: '#d97706',
    tint: '#f3f4f6',
    ink: '#111827',
    muted: '#5b6472',
    margin: [18, 18],
  },
  {
    id: 8,
    name: 'Split',
    blurb: 'The logo in a tinted panel beside the details.',
    layout: 'split',
    heading: 'boxed',
    font: SANS,
    accent: '#0369a1',
    tint: '#e0f2fe',
    ink: '#10222e',
    muted: '#557082',
    margin: [18, 18],
  },
  {
    id: 9,
    name: 'Watermark',
    blurb: 'Your logo, faint, behind the letter.',
    layout: 'watermark',
    heading: 'underline',
    font: SERIF,
    accent: '#166534',
    tint: '#dff3e6',
    ink: '#14251a',
    muted: '#566b5d',
    margin: [20, 20],
  },
  {
    id: 10,
    name: 'Ribbon',
    blurb: 'Folded corners in colour, top and bottom.',
    layout: 'ribbon',
    heading: 'bar',
    font: SANS,
    accent: '#6d28d9',
    tint: '#ebe2fb',
    ink: '#1f1633',
    muted: '#655a7d',
    margin: [20, 20],
  },
];

/** The ten, as the gallery lists them. The rest of a design is nobody's business but ours. */
export const LETTER_DESIGNS: readonly { id: number; name: string; blurb: string }[] =
  DESIGNS.map(({ id, name, blurb }) => ({ id, name, blurb }));

/**
 * The design for a number, and the first one for a number that is not one of the ten.
 *
 * It cannot arrive out of range — the API refuses it and so does the database — but a
 * letter that renders nothing because of a bad number is a blank sheet somebody prints.
 */
function designFor(id: number): Design {
  return DESIGNS.find((design) => design.id === id) ?? (DESIGNS[0] as Design);
}

/**
 * The sizes a page of text can be set at, from comfortable to as tight as stays readable.
 *
 * Size, leading and the gap between paragraphs move TOGETHER. Shrinking the type alone
 * leaves lines floating too far apart, and closing the leading alone makes a page that
 * is the same grey as before with less air; the eye reads all three as one setting.
 *
 * AN ORDERED LIST, because fitting a page is walking down it: each step is the next thing
 * to try when the one before did not fit. See `LetterSheet`.
 */
const TYPE = [
  { size: '10.5pt', leading: 1.6, gap: '3.4mm', top: '9mm' },
  { size: '9.5pt', leading: 1.45, gap: '2.4mm', top: '7mm' },
  { size: '9pt', leading: 1.38, gap: '2mm', top: '6mm' },
  // The floor. Below this a letter is something people hold at arm's length, and a page
  // that still does not fit is one the owner has to split — see the marker in the sheet.
  { size: '8.5pt', leading: 1.32, gap: '1.6mm', top: '5mm' },
] as const;

const TIGHTEST = TYPE.length - 1;
/** The floor by name, so a step that is somehow out of range still has a setting. */
const FLOOR = TYPE[3];

/** Where the estimate from the text starts a page that cannot be measured. */
const ESTIMATED_STEP = { normal: 0, compact: 1, dense: 2, overflow: TIGHTEST } as const;

/**
 * The height of a sheet, as a multiple of its width: 296mm over 210mm.
 *
 * 296 AND NOT 297, and it has to agree with `.letter-sheet` in globals.css, which gives a
 * sheet this same minimum height on screen and exactly this height on paper. A sheet as
 * tall as the paper is one rounding error from being taller than it; a millimetre of
 * slack is what makes "it fits" on screen mean "it fits" on the printer.
 *
 * A sheet is never SHORTER than this — that is what the minimum is for — so being taller
 * than it is the one and only sign that the text did not fit.
 */
const SHEET = 296 / 210;

export interface LetterDocumentProps {
  design: number;
  letterhead: LetterLetterhead;
  /** The company's logo from the profile — a short-lived signed link, or null. */
  logoUrl: string | null;
  pages: readonly FilledPage[];
  owner: { signatureUrl: string | null; stampUrl: string | null; name: string; title: string };
  employee: { name: string; signatureUrl: string | null };
  /** Draw only the first N pages. A gallery thumbnail is the first page and no more. */
  maxPages?: number;
}

export function LetterDocument({
  design: designId,
  letterhead,
  logoUrl,
  pages,
  owner,
  employee,
  maxPages,
}: LetterDocumentProps) {
  const design = designFor(designId);
  const shown = maxPages === undefined ? pages : pages.slice(0, maxPages);

  return (
    <div className="letter-doc">
      {shown.map((page, index) => (
        <LetterSheet
          // The index is the identity here: pages have no id, and a letter's pages are
          // never reordered between two renders of the same document.
          key={index}
          design={design}
          letterhead={letterhead}
          logoUrl={logoUrl}
          page={page}
          owner={owner}
          employee={employee}
          number={index + 1}
          // Of the WHOLE letter, not of what a thumbnail happens to be showing.
          of={pages.length}
        />
      ))}
    </div>
  );
}

/**
 * One page of the letter, on one sheet of paper — set as large as will fit on it.
 *
 * THE FAILURE THIS EXISTS FOR. On screen a sheet has a MINIMUM height: give it more text
 * than an A4 holds and it simply grows, the border grows with it, and the preview looks
 * perfectly good. On paper there is no growing. The same page is taller than the sheet it
 * is printed on, and its last few millimetres — the page number, sometimes the signature
 * — are carried over to a second sheet on their own. The owner approves a preview and
 * downloads something else.
 *
 * SO THE PAGE IS MEASURED, AND TIGHTENED UNTIL IT FITS. It starts at the comfortable
 * size; if the sheet comes out taller than an A4, the type goes down one step and it is
 * measured again, down to a floor. What is on screen is then a sheet of exactly the
 * paper's proportions, and what prints is the same thing.
 *
 * WHY MEASURED AND NOT WORKED OUT. It was worked out — a count of lines from the text
 * (`pageFit`) — and that is what let this through: the count cannot know that this
 * design's letterhead is 12mm taller than that one's, or how a particular face sets a
 * particular line. Thirty lines "fitted" by the count and overflowed by one line on the
 * page. Only the laid-out page knows its own height. The count is kept as the answer for
 * a copy that is not laid out at all and so cannot be measured.
 *
 * `useLayoutEffect`, so every step happens before the browser paints: the page is never
 * seen at a size it is about to leave.
 */
function LetterSheet({
  design,
  letterhead,
  logoUrl,
  page,
  owner,
  employee,
  number,
  of,
}: {
  design: Design;
  letterhead: LetterLetterhead;
  logoUrl: string | null;
  page: FilledPage;
  owner: LetterDocumentProps['owner'];
  employee: LetterDocumentProps['employee'];
  number: number;
  of: number;
}) {
  const sheet = useRef<HTMLElement>(null);
  /**
   * How far down TYPE this page has had to go, and whether even the floor was not enough
   * — remembered FOR one page in one design. A different page, or a different design,
   * starts again from the comfortable size: text that was deleted must be able to give
   * the type its size back, and that only happens if nothing is carried over.
   */
  const [fit, setFit] = useState({ page, design: design.id, step: 0, over: false });
  if (fit.page !== page || fit.design !== design.id) {
    setFit({ page, design: design.id, step: 0, over: false });
  }

  /**
   * Looks at the sheet as it is laid out NOW and, if it does not fit, asks for the next
   * step down.
   *
   * IT SETS STATE ONLY WHEN THERE IS SOMETHING TO CHANGE, and that is not tidiness. This
   * runs after every render; a call that set the state to what it already was would be
   * a render, which would be a measurement, which would be a call — fifty times, until
   * React stops it and replaces the letter with an error. So the question "is anything
   * different?" is asked here, against this render's own `fit`, before React is told
   * anything at all.
   */
  const measure = () => {
    const element = sheet.current;
    if (!element) return;

    /*
     * NOT LAID OUT — a copy inside something `display: none`. There is nothing to
     * measure, so the estimate from the text is used as it stands. Nothing in the app
     * prints such a copy (the letter's print copy is laid out off-screen for exactly this
     * reason, see LetterPrintHost), but a sheet that silently stayed at the largest size
     * whenever it could not see itself would be the old bug with a new cause.
     */
    if (element.offsetWidth === 0) {
      const estimated = ESTIMATED_STEP[pageFit(page)];
      if (fit.step !== estimated) setFit((current) => ({ ...current, step: estimated }));
      return;
    }

    // offsetWidth/Height are LAYOUT sizes: the preview's scale transform does not change
    // them, so a thumbnail and the full-size sheet reach the same answer.
    const tooTall = element.offsetHeight > element.offsetWidth * SHEET + 1;

    if (tooTall && fit.step < TIGHTEST) {
      /*
       * ONE STEP DOWN FROM THE STEP THAT WAS MEASURED, and only if that is still the
       * step in force. Two measurements of the same render — the effect and the
       * observer, or development mode running the effect twice — must not each take a
       * step: the second would be tightening a page on the strength of a measurement
       * taken before the first had any effect, and the letter would end up smaller
       * than it needs to be.
       */
      const measured = fit.step;
      setFit((current) =>
        current.step === measured ? { ...current, step: measured + 1 } : current,
      );
    } else if (fit.step === TIGHTEST && fit.over !== tooTall) {
      // At the floor: there is nothing left to try, only something to say.
      setFit((current) => ({ ...current, over: tooTall }));
    }
  };

  // After every render, because every render may have changed the height: a tighter
  // step, a new value in a blank, a different design.
  useLayoutEffect(measure);

  /*
   * And when the sheet changes height WITHOUT a render — a web font arriving, a logo
   * loading into a slot whose width it sets.
   *
   * The observer is created once and calls whatever `measure` is CURRENT, through a ref.
   * Handing it this render's `measure` directly would mean a new observer on every
   * render — and every new observer reports once on being attached, which is one more
   * measurement per render for nothing.
   */
  const latest = useRef(measure);
  useLayoutEffect(() => {
    latest.current = measure;
  });
  useLayoutEffect(() => {
    const element = sheet.current;
    if (!element) return;
    const observer = new ResizeObserver(() => latest.current());
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const type = TYPE[fit.step] ?? FLOOR;

  return (
    <section
      ref={sheet}
      className="letter-sheet"
      // Read by the print rules: a page that fits is held to exactly one sheet, and only
      // one that cannot be made to fit is allowed to run on to a second.
      data-over={fit.over ? '' : undefined}
      style={{ fontFamily: design.font, color: design.ink }}
    >
      <NameWatermark design={design} name={letterhead.companyName} />

      <Decoration design={design} letterhead={letterhead} logoUrl={logoUrl} />

      <Letterhead design={design} letterhead={letterhead} logoUrl={logoUrl} />

      <div
        className="relative flex flex-1 flex-col"
        style={{
          padding: `${type.top} ${design.margin[1]}mm 6mm ${design.margin[0]}mm`,
          fontSize: type.size,
          lineHeight: type.leading,
        }}
      >
        {page.heading && <Heading design={design}>{page.heading}</Heading>}

        {page.paragraphs.map((paragraph, i) => {
          // A section title or a subject line, set in bold — see `leadLine`.
          const lead = leadLine(paragraph);
          return (
            // `pre-line` keeps a single line break inside a paragraph — an address,
            // a list, a title over its text — while still wrapping it like prose.
            <p key={i} style={{ marginBottom: type.gap, whiteSpace: 'pre-line' }}>
              {lead ? (
                <>
                  <strong style={{ fontWeight: 700 }}>{lead.title}</strong>
                  {lead.rest && `\n${lead.rest}`}
                </>
              ) : (
                paragraph
              )}
            </p>
          );
        })}

        {page.fields.length > 0 && <Fields design={design} fields={page.fields} />}

        {page.signer !== 'none' && (
          /*
           * `mt-auto` is what puts the signatures at the FOOT of the page rather than
           * wherever the text happened to stop. A short letter signed halfway down the
           * sheet looks unfinished, and it leaves room under the signature for a line
           * to be added afterwards.
           */
          <div
            className="mt-auto flex items-end justify-between"
            style={{ paddingTop: fit.step === 0 ? '10mm' : '6mm', gap: '10mm' }}
          >
            {(page.signer === 'owner' || page.signer === 'both') && (
              <OwnerSignature
                design={design}
                owner={owner}
                companyName={letterhead.companyName}
              />
            )}
            {(page.signer === 'employee' || page.signer === 'both') && (
              <EmployeeSignature design={design} employee={employee} />
            )}
          </div>
        )}
      </div>

      <Footer design={design} letterhead={letterhead} page={number} of={of} />

      {/*
       * WHERE THE PAPER ENDS, drawn across a page that is too long even at the smallest
       * type.
       *
       * The one case fitting cannot fix, so it is shown instead of hidden: a red rule at
       * exactly the height of an A4, with what it means written on it. Everything under
       * the rule is what will be carried to a second sheet — the owner can see WHICH
       * lines to move to a new page, rather than being told there is "too much text".
       *
       * ON SCREEN ONLY. It is a note to the person writing the letter, and must never be
       * on the letter itself.
       */}
      {fit.over && (
        <div
          className="pointer-events-none absolute inset-x-0 print:hidden"
          style={{ top: '296mm', borderTop: '0.6mm dashed #dc2626' }}
        >
          <span
            style={{
              position: 'absolute',
              right: '4mm',
              bottom: '1.2mm',
              padding: '1mm 2.5mm',
              borderRadius: '1mm',
              background: '#dc2626',
              color: '#ffffff',
              fontFamily: SANS,
              fontSize: '8.5pt',
              fontWeight: 600,
              lineHeight: 1.3,
            }}
          >
            The sheet ends here. Move the text below this line to a new page.
          </span>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

const addressLines = (letterhead: LetterLetterhead) =>
  letterhead.address
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

const contacts = (letterhead: LetterLetterhead) =>
  [letterhead.phone, letterhead.email, letterhead.website].filter((part) => part !== '');

function Logo({
  src,
  height,
  maxWidth = 46,
}: {
  src: string;
  height: number;
  maxWidth?: number;
}) {
  return (
    /*
     * A plain <img>: the source is a short-lived signed link to a private bucket, which
     * next/image cannot fetch. Fixed height, auto width and `contain` — a wordmark and a
     * round badge both have to sit here without either being stretched.
     */
    <img
      src={src}
      alt=""
      style={{
        height: `${height}mm`,
        width: 'auto',
        maxWidth: `${maxWidth}mm`,
        objectFit: 'contain',
        flexShrink: 0,
      }}
    />
  );
}

/** "Page 1 of 2" — and nothing at all on a one-page letter, where it is noise. */
const pageLabel = (page: number, of: number) => (of > 1 ? `Page ${page} of ${of}` : '');

const small: CSSProperties = { fontSize: '8.5pt', lineHeight: 1.45 };
const tiny: CSSProperties = { fontSize: '8pt', lineHeight: 1.4 };

function Heading({ design, children }: { design: Design; children: ReactNode }) {
  const base: CSSProperties = {
    fontSize: '15pt',
    fontWeight: 700,
    lineHeight: 1.25,
    marginBottom: '6mm',
  };

  switch (design.heading) {
    case 'centred':
      return (
        <h2
          style={{
            ...base,
            textAlign: 'center',
            textTransform: 'uppercase',
            letterSpacing: '0.14em',
            fontSize: '13pt',
            color: design.accent,
          }}
        >
          {children}
        </h2>
      );
    case 'underline':
      return (
        <h2
          style={{
            ...base,
            paddingBottom: '2mm',
            borderBottom: `1.6pt solid ${design.accent}`,
          }}
        >
          {children}
        </h2>
      );
    case 'bar':
      return (
        <h2
          style={{ ...base, paddingLeft: '4mm', borderLeft: `1.4mm solid ${design.accent}` }}
        >
          {children}
        </h2>
      );
    case 'boxed':
      return (
        <h2
          style={{
            ...base,
            padding: '2.6mm 4mm',
            background: design.tint,
            color: design.accent,
            borderRadius: '1.2mm',
          }}
        >
          {children}
        </h2>
      );
    default:
      return <h2 style={{ ...base, fontSize: '18pt', fontWeight: 300 }}>{children}</h2>;
  }
}

/**
 * The extra fields — "Designation: Site Supervisor" — as a ruled list.
 *
 * A TABLE, because that is what it is: a column of names beside a column of values, which
 * has to stay aligned when one label wraps and the next does not.
 */
function Fields({
  design,
  fields,
}: {
  design: Design;
  fields: readonly { label: string; value: string }[];
}) {
  return (
    <table style={{ width: '100%', margin: '2mm 0 4mm', borderCollapse: 'collapse' }}>
      <tbody>
        {fields.map((field, i) => (
          <tr key={i} style={{ borderBottom: `0.5pt solid ${design.tint}` }}>
            <td
              style={{
                width: '48mm',
                padding: '1.7mm 3mm 1.7mm 0',
                verticalAlign: 'top',
                fontSize: '9pt',
                color: design.muted,
              }}
            >
              {field.label}
            </td>
            <td style={{ padding: '1.7mm 0', fontWeight: 600, whiteSpace: 'pre-line' }}>
              {field.value}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Wide enough for a name and a designation, narrow enough that two fit side by side. */
const SIGNATURE_WIDTH = '76mm';

/**
 * The company's side: the signature, the stamp across it, and who signed.
 *
 * THE STAMP OVERLAPS THE SIGNATURE AND THE RULE, on purpose. That is where a rubber stamp
 * lands on a real letter — half on the ink, half on the paper — and it is what makes the
 * pair read as one act of signing rather than two images placed near each other. It is
 * why the uploaded stamp has its paper made transparent (lib/boundedPng): a white
 * rectangle here would cover the signature it is supposed to sit across.
 *
 * WITH NEITHER IMAGE, IT IS STILL A PLACE TO SIGN. The space above the rule is kept, so a
 * company that has uploaded nothing prints a letter it can sign and stamp by hand.
 */
function OwnerSignature({
  design,
  owner,
  companyName,
}: {
  design: Design;
  owner: LetterDocumentProps['owner'];
  companyName: string;
}) {
  return (
    <div style={{ width: SIGNATURE_WIDTH }}>
      <div style={{ position: 'relative', height: '24mm' }}>
        {owner.signatureUrl && (
          <img
            src={owner.signatureUrl}
            alt=""
            style={{
              position: 'absolute',
              left: 0,
              bottom: '0.5mm',
              maxHeight: '20mm',
              maxWidth: '50mm',
              objectFit: 'contain',
            }}
          />
        )}
        {owner.stampUrl && (
          <img
            src={owner.stampUrl}
            alt=""
            style={{
              position: 'absolute',
              right: 0,
              bottom: '-7mm',
              height: '30mm',
              width: '30mm',
              objectFit: 'contain',
              opacity: 0.9,
              // A stamp put on dead level looks printed. A few degrees looks stamped.
              transform: 'rotate(-7deg)',
            }}
          />
        )}
      </div>
      <div style={{ borderTop: `0.7pt solid ${design.ink}` }} />
      <p style={{ marginTop: '1.4mm', fontSize: '9.5pt', fontWeight: 700 }}>
        {owner.name || 'Authorised signatory'}
      </p>
      {owner.title && <p style={{ ...small, color: design.muted }}>{owner.title}</p>}
      <p style={{ ...small, color: design.muted }}>For {companyName}</p>
    </div>
  );
}

/**
 * The employee's side: a place to sign, their name, and the date they signed.
 *
 * A DATE LINE HERE AND NOT ON THE COMPANY'S SIDE. The company's date is the date of the
 * letter, already printed in it. The employee's is the day they accepted, which is a
 * different day, is not known when the letter is made, and is the one that matters if the
 * acceptance is ever questioned.
 */
function EmployeeSignature({
  design,
  employee,
}: {
  design: Design;
  employee: LetterDocumentProps['employee'];
}) {
  return (
    <div style={{ width: SIGNATURE_WIDTH }}>
      <div style={{ position: 'relative', height: '24mm' }}>
        {employee.signatureUrl && (
          <img
            src={employee.signatureUrl}
            alt=""
            style={{
              position: 'absolute',
              left: 0,
              bottom: '0.5mm',
              maxHeight: '20mm',
              maxWidth: '60mm',
              objectFit: 'contain',
            }}
          />
        )}
      </div>
      <div style={{ borderTop: `0.7pt solid ${design.ink}` }} />
      <p style={{ marginTop: '1.4mm', fontSize: '9.5pt', fontWeight: 700 }}>
        {employee.name || 'Employee'}
      </p>
      <p style={{ ...small, color: design.muted }}>Signature of employee</p>
      <p style={{ ...small, color: design.muted }}>Date: ____________________</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The ten designs: what is behind the page, above it and below it
// ---------------------------------------------------------------------------

interface PartProps {
  design: Design;
  letterhead: LetterLetterhead;
  logoUrl: string | null;
}

/**
 * The company's name, behind the letter, on every design.
 *
 * DIAGONAL, AND REPEATED — the payslip's watermark, on purpose. A company's payslips and
 * its letters leave the building in the same envelope, and a mark that slants across one
 * and not the other reads as two different companies' paper. Same angle, same rows of
 * the name, same faintness (see `.payslip-watermark` in globals.css).
 *
 * NOT THE PAYSLIP'S CLASSES, though, for two reasons. Its size is in rem, and this sheet
 * is drawn in millimetres and points so that it prints the size it was designed at; and
 * its colour is one fixed ink, where a letter's mark should be in the colour of the design
 * the company chose.
 *
 * IT MARKS THE SHEET AS THIS COMPANY'S, which matters more on a letter than anywhere else
 * in the product. A signed offer is a document somebody may photocopy, crop or retype the
 * figures on, and a name running through the background of every paragraph is what a
 * cropped or pasted-over copy does not have.
 *
 * FAINT, AND BEHIND. It is the first thing in the sheet, so everything else — a band, a
 * rail, the writing — is drawn over it, and at this opacity it cannot be mistaken for
 * text or make any word harder to read. Printed because `.letter-doc` asks for exact
 * colour; a browser would otherwise drop it with the other backgrounds.
 *
 * OVERSIZED, THEN CLIPPED. A rectangle turned thirty degrees no longer reaches the corners
 * of the rectangle it was cut from, so the layer is scaled up until it does and the sheet
 * — which already hides its overflow — trims what hangs past the edge.
 *
 * THE NUMBER ACROSS FOLLOWS THE NAME. Three of "Acme" in a row is a texture; three of
 * "Northwind Fabrication and Engineering Works" is one unbroken line of capitals with no
 * gap to tell where a name ends. A long name gets fewer to a row.
 */
function NameWatermark({ design, name }: { design: Design; name: string }) {
  const text = name.trim();
  if (text === '') return null;

  const across = text.length <= 14 ? 4 : text.length <= 30 ? 3 : 2;
  const rows = 10;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none select-none"
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-around',
        transform: 'rotate(-30deg) scale(1.7)',
        transformOrigin: 'center',
        color: design.accent,
        opacity: 0.06,
      }}
    >
      {Array.from({ length: rows }, (_, row) => (
        <div
          key={row}
          style={{
            display: 'flex',
            justifyContent: 'space-around',
            gap: '10mm',
            whiteSpace: 'nowrap',
            fontSize: '14pt',
            fontWeight: 700,
            letterSpacing: '0.12em',
            textTransform: 'uppercase',
            // Every other row is pushed half a step along, so the names fall between the
            // ones above rather than stacking into columns that read as stripes.
            marginLeft: row % 2 === 0 ? 0 : '22mm',
          }}
        >
          {Array.from({ length: across }, (_, col) => (
            <span key={col}>{text}</span>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Whatever sits BEHIND the writing — a rail, a frame, a faded logo, folded corners. */
function Decoration({ design, letterhead, logoUrl }: PartProps) {
  const layer: CSSProperties = { position: 'absolute', pointerEvents: 'none' };

  switch (design.layout) {
    case 'rail':
      return (
        <div
          aria-hidden="true"
          style={{
            ...layer,
            left: 0,
            top: 0,
            bottom: 0,
            width: '16mm',
            background: design.accent,
          }}
        >
          <span
            style={{
              position: 'absolute',
              left: '50%',
              bottom: '14mm',
              // Read bottom-to-top, the way the spine of a book is.
              writingMode: 'vertical-rl',
              transform: 'translateX(-50%) rotate(180deg)',
              whiteSpace: 'nowrap',
              color: '#ffffff',
              fontSize: '9pt',
              fontWeight: 600,
              letterSpacing: '0.32em',
              textTransform: 'uppercase',
              opacity: 0.92,
            }}
          >
            {letterhead.companyName}
          </span>
        </div>
      );

    case 'framed':
      return (
        <>
          <div
            aria-hidden="true"
            style={{ ...layer, inset: '7mm', border: `1.3pt solid ${design.accent}` }}
          />
          <div
            aria-hidden="true"
            style={{ ...layer, inset: '8.8mm', border: `0.4pt solid ${design.accent}` }}
          />
        </>
      );

    case 'watermark':
      return (
        <div
          aria-hidden="true"
          className="flex items-center justify-center"
          style={{ ...layer, inset: 0 }}
        >
          {/*
           * With no logo this design adds nothing of its own, and that is fine: the
           * company's name is already behind every letter (see NameWatermark), so the
           * page is never left without a mark.
           */}
          {logoUrl && (
            <img
              src={logoUrl}
              alt=""
              style={{
                width: '118mm',
                maxHeight: '118mm',
                objectFit: 'contain',
                opacity: 0.07,
              }}
            />
          )}
        </div>
      );

    case 'ribbon': {
      // A CSS triangle: a zero-size box whose one coloured border is the shape.
      const corner = (size: number, colour: string, at: 'top' | 'bottom'): CSSProperties =>
        at === 'top'
          ? {
              ...layer,
              top: 0,
              right: 0,
              width: 0,
              height: 0,
              borderStyle: 'solid',
              borderWidth: `0 ${size}mm ${size}mm 0`,
              borderColor: `transparent ${colour} transparent transparent`,
            }
          : {
              ...layer,
              bottom: 0,
              left: 0,
              width: 0,
              height: 0,
              borderStyle: 'solid',
              borderWidth: `${size}mm 0 0 ${size}mm`,
              borderColor: `transparent transparent transparent ${colour}`,
            };

      return (
        <>
          <div aria-hidden="true" style={corner(58, design.tint, 'top')} />
          <div aria-hidden="true" style={corner(40, design.accent, 'top')} />
          {/* Smaller than the top pair: the signature sits just inside this corner. */}
          <div aria-hidden="true" style={corner(30, design.tint, 'bottom')} />
          <div aria-hidden="true" style={corner(19, design.accent, 'bottom')} />
        </>
      );
    }

    default:
      return null;
  }
}

function Letterhead({ design, letterhead, logoUrl }: PartProps) {
  const lines = addressLines(letterhead);
  const reach = contacts(letterhead);
  const { companyName, registration } = letterhead;
  const [left, right] = design.margin;

  switch (design.layout) {
    case 'classic':
      return (
        <header
          className="relative text-center"
          style={{ padding: `15mm ${right}mm 0 ${left}mm` }}
        >
          {logoUrl && (
            <div className="flex justify-center" style={{ marginBottom: '3mm' }}>
              <Logo src={logoUrl} height={18} maxWidth={60} />
            </div>
          )}
          <p
            style={{
              fontSize: '20pt',
              fontWeight: 700,
              letterSpacing: '0.12em',
              textTransform: 'uppercase',
              color: design.accent,
              lineHeight: 1.2,
            }}
          >
            {companyName}
          </p>
          {lines.length > 0 && (
            <p style={{ ...small, marginTop: '1.6mm', color: design.muted }}>
              {lines.join(' · ')}
            </p>
          )}
          {reach.length > 0 && (
            <p style={{ ...small, color: design.muted }}>{reach.join(' · ')}</p>
          )}
          <div style={{ marginTop: '5mm', borderTop: `2.2pt solid ${design.accent}` }} />
          <div style={{ marginTop: '1mm', borderTop: `0.5pt solid ${design.accent}` }} />
        </header>
      );

    case 'band':
      return (
        <header
          className="relative flex items-center justify-between"
          style={{
            padding: `11mm ${right}mm 11mm ${left}mm`,
            gap: '8mm',
            background: design.accent,
            color: '#ffffff',
          }}
        >
          <div className="flex items-center" style={{ gap: '4mm' }}>
            {logoUrl && (
              // On a white tile: a logo drawn for white paper would vanish into the band.
              <div style={{ padding: '2mm', background: '#ffffff', borderRadius: '2mm' }}>
                <Logo src={logoUrl} height={14} maxWidth={34} />
              </div>
            )}
            <p style={{ fontSize: '18pt', fontWeight: 700, lineHeight: 1.15 }}>
              {companyName}
            </p>
          </div>
          <div className="text-right" style={{ ...small, maxWidth: '70mm' }}>
            {lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
            {reach.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        </header>
      );

    case 'rail':
      return (
        <header className="relative" style={{ padding: `15mm ${right}mm 0 ${left}mm` }}>
          <div className="flex items-start justify-between" style={{ gap: '8mm' }}>
            <div className="flex items-center" style={{ gap: '4mm' }}>
              {logoUrl && <Logo src={logoUrl} height={15} />}
              <div>
                <p
                  style={{
                    fontSize: '18pt',
                    fontWeight: 700,
                    color: design.accent,
                    lineHeight: 1.15,
                  }}
                >
                  {companyName}
                </p>
                {registration && (
                  <p style={{ ...tiny, color: design.muted }}>{registration}</p>
                )}
              </div>
            </div>
            <div
              className="text-right"
              style={{ ...small, color: design.muted, maxWidth: '62mm' }}
            >
              {lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
              {reach.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          </div>
          <div style={{ marginTop: '6mm', borderTop: `1pt solid ${design.tint}` }} />
        </header>
      );

    case 'minimal':
      return (
        <header className="relative" style={{ padding: `18mm ${right}mm 0 ${left}mm` }}>
          <div className="flex items-end justify-between" style={{ gap: '8mm' }}>
            <div className="flex items-center" style={{ gap: '3.5mm' }}>
              {logoUrl && <Logo src={logoUrl} height={11} maxWidth={32} />}
              <p style={{ fontSize: '13pt', fontWeight: 600, letterSpacing: '0.06em' }}>
                {companyName}
              </p>
            </div>
            <p className="text-right" style={{ ...tiny, color: design.muted }}>
              {reach.join('   |   ')}
            </p>
          </div>
          <div style={{ marginTop: '5mm', borderTop: '0.5pt solid #c9c9c9' }} />
        </header>
      );

    case 'corporate':
      return (
        <header className="relative">
          <div
            className="flex items-start justify-between"
            style={{ padding: `14mm ${right}mm 6mm ${left}mm`, gap: '10mm' }}
          >
            <div className="flex items-center" style={{ gap: '4mm' }}>
              {logoUrl && <Logo src={logoUrl} height={17} />}
              <div>
                <p style={{ fontSize: '17pt', fontWeight: 700, lineHeight: 1.15 }}>
                  {companyName}
                </p>
                {registration && (
                  <p style={{ ...tiny, marginTop: '1mm', color: design.muted }}>
                    {registration}
                  </p>
                )}
              </div>
            </div>
            <dl style={{ ...tiny, maxWidth: '72mm' }}>
              {(
                [
                  ['Address', lines.join(', ')],
                  ['Phone', letterhead.phone],
                  ['Email', letterhead.email],
                  ['Web', letterhead.website],
                ] as const
              )
                .filter(([, value]) => value !== '')
                .map(([label, value]) => (
                  <div key={label} className="flex" style={{ gap: '2.5mm' }}>
                    <dt
                      style={{
                        width: '13mm',
                        flexShrink: 0,
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.06em',
                        color: design.accent,
                      }}
                    >
                      {label}
                    </dt>
                    <dd style={{ color: design.muted }}>{value}</dd>
                  </div>
                ))}
            </dl>
          </div>
          <div style={{ height: '2.2mm', background: design.accent }} />
          <div style={{ height: '0.6mm', marginTop: '0.8mm', background: design.ink }} />
        </header>
      );

    case 'framed':
      return (
        <header
          className="relative text-center"
          style={{ padding: `19mm ${right}mm 0 ${left}mm` }}
        >
          {logoUrl && (
            <div className="flex justify-center" style={{ marginBottom: '3mm' }}>
              <Logo src={logoUrl} height={18} maxWidth={60} />
            </div>
          )}
          <p
            style={{
              fontSize: '21pt',
              fontVariant: 'small-caps',
              letterSpacing: '0.08em',
              color: design.accent,
              lineHeight: 1.2,
            }}
          >
            {companyName}
          </p>
          <div
            className="flex items-center justify-center"
            style={{ gap: '3mm', margin: '2.6mm 0', color: design.accent }}
          >
            <span style={{ width: '32mm', borderTop: `0.5pt solid ${design.accent}` }} />
            <span style={{ fontSize: '7pt', lineHeight: 1 }}>◆</span>
            <span style={{ width: '32mm', borderTop: `0.5pt solid ${design.accent}` }} />
          </div>
          {lines.length > 0 && (
            <p style={{ ...small, fontStyle: 'italic', color: design.muted }}>
              {lines.join(', ')}
            </p>
          )}
        </header>
      );

    case 'block':
      return (
        <header className="relative">
          <div
            className="flex items-center justify-between"
            style={{
              padding: `13mm ${right}mm 11mm ${left}mm`,
              gap: '8mm',
              background: design.ink,
              color: '#ffffff',
            }}
          >
            <div>
              <p
                style={{
                  fontSize: '22pt',
                  fontWeight: 800,
                  textTransform: 'uppercase',
                  letterSpacing: '0.02em',
                  lineHeight: 1.1,
                }}
              >
                {companyName}
              </p>
              {registration && (
                <p style={{ ...tiny, marginTop: '1.6mm', color: design.accent }}>
                  {registration}
                </p>
              )}
            </div>
            {logoUrl && (
              <div style={{ padding: '2mm', background: '#ffffff', borderRadius: '1.5mm' }}>
                <Logo src={logoUrl} height={15} maxWidth={36} />
              </div>
            )}
          </div>
          <div style={{ height: '2mm', background: design.accent }} />
          <div
            className="flex items-center justify-between"
            style={{
              ...tiny,
              padding: `2.4mm ${right}mm 2.4mm ${left}mm`,
              gap: '6mm',
              background: design.tint,
              color: design.muted,
            }}
          >
            <span>{lines.join(', ')}</span>
            <span className="text-right">{reach.join('  ·  ')}</span>
          </div>
        </header>
      );

    case 'split':
      return (
        <header
          className="relative flex"
          style={{ borderBottom: `1.2pt solid ${design.accent}` }}
        >
          <div
            className="flex items-center justify-center"
            style={{
              width: '62mm',
              flexShrink: 0,
              padding: '11mm 8mm',
              background: design.tint,
            }}
          >
            {logoUrl ? (
              <Logo src={logoUrl} height={22} maxWidth={44} />
            ) : (
              // The panel is the design, so it is never left empty: with no logo it
              // carries the company's initial, the way a monogram would.
              <span
                className="flex items-center justify-center"
                style={{
                  width: '22mm',
                  height: '22mm',
                  borderRadius: '50%',
                  background: design.accent,
                  color: '#ffffff',
                  fontSize: '24pt',
                  fontWeight: 700,
                }}
              >
                {companyName.trim().charAt(0).toUpperCase()}
              </span>
            )}
          </div>
          <div style={{ flex: 1, padding: `11mm ${right}mm 8mm 10mm` }}>
            <p
              style={{
                fontSize: '18pt',
                fontWeight: 700,
                color: design.accent,
                lineHeight: 1.15,
              }}
            >
              {companyName}
            </p>
            <div style={{ ...small, marginTop: '1.8mm', color: design.muted }}>
              {lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
              {registration && <p>{registration}</p>}
            </div>
          </div>
        </header>
      );

    case 'watermark':
      return (
        <header className="relative" style={{ padding: `15mm ${right}mm 0 ${left}mm` }}>
          <div className="flex items-center justify-between" style={{ gap: '8mm' }}>
            {logoUrl ? <Logo src={logoUrl} height={17} /> : <span />}
            <div className="text-right">
              <p
                style={{
                  fontSize: '18pt',
                  fontWeight: 700,
                  color: design.accent,
                  lineHeight: 1.2,
                }}
              >
                {companyName}
              </p>
              {lines.length > 0 && (
                <p style={{ ...small, color: design.muted }}>{lines.join(', ')}</p>
              )}
              {reach.length > 0 && (
                <p style={{ ...small, color: design.muted }}>{reach.join(' · ')}</p>
              )}
            </div>
          </div>
          <div className="flex justify-end" style={{ marginTop: '5mm' }}>
            <div
              style={{
                flex: 1,
                alignSelf: 'flex-end',
                borderTop: `0.6pt solid ${design.accent}`,
              }}
            />
            <div style={{ width: '34mm', height: '1.4mm', background: design.accent }} />
          </div>
        </header>
      );

    default:
      // 'ribbon'. The right-hand padding clears the folded corner above it.
      return (
        <header className="relative" style={{ padding: `16mm 62mm 0 ${left}mm` }}>
          <div className="flex items-center" style={{ gap: '4mm' }}>
            {logoUrl && <Logo src={logoUrl} height={16} />}
            <p style={{ fontSize: '18pt', fontWeight: 700, lineHeight: 1.15 }}>
              {companyName}
            </p>
          </div>
          <div style={{ ...small, marginTop: '2.4mm', color: design.muted }}>
            {lines.length > 0 && <p>{lines.join(', ')}</p>}
            {reach.length > 0 && <p>{reach.join(' · ')}</p>}
          </div>
          <div
            style={{
              width: '24mm',
              height: '1.4mm',
              marginTop: '4mm',
              background: design.accent,
            }}
          />
        </header>
      );
  }
}

function Footer({
  design,
  letterhead,
  page,
  of,
}: {
  design: Design;
  letterhead: LetterLetterhead;
  page: number;
  of: number;
}) {
  const lines = addressLines(letterhead);
  const reach = contacts(letterhead);
  const { companyName, registration } = letterhead;
  const [left, right] = design.margin;
  const pageOf = pageLabel(page, of);
  const joined = (parts: string[], with_ = ' · ') => parts.filter((p) => p !== '').join(with_);

  switch (design.layout) {
    case 'band':
      return (
        <footer className="relative">
          <div
            className="flex items-center justify-between"
            style={{
              ...tiny,
              padding: `3.4mm ${right}mm 3.4mm ${left}mm`,
              gap: '6mm',
              background: design.tint,
              color: design.muted,
            }}
          >
            <span>{registration}</span>
            <span>{pageOf}</span>
          </div>
          <div style={{ height: '3mm', background: design.accent }} />
        </footer>
      );

    case 'minimal':
      return (
        <footer
          className="relative flex items-end justify-between"
          style={{
            ...tiny,
            padding: `0 ${right}mm 12mm ${left}mm`,
            gap: '8mm',
            color: design.muted,
          }}
        >
          <span>{joined([lines.join(', '), registration])}</span>
          <span style={{ flexShrink: 0 }}>{pageOf}</span>
        </footer>
      );

    case 'corporate':
      return (
        <footer className="relative">
          <div style={{ height: '1.2mm', background: design.accent }} />
          <p
            className="text-center"
            style={{ ...tiny, padding: `2.8mm ${right}mm 8mm ${left}mm`, color: design.muted }}
          >
            {joined([companyName, pageOf])}
          </p>
        </footer>
      );

    case 'framed':
      return (
        <footer
          className="relative text-center"
          style={{
            ...tiny,
            padding: `0 ${right}mm 15mm ${left}mm`,
            fontStyle: 'italic',
            color: design.muted,
          }}
        >
          <p>{joined(reach)}</p>
          <p>{joined([registration, pageOf])}</p>
        </footer>
      );

    case 'block':
      return (
        <footer
          className="relative flex items-center justify-between"
          style={{
            ...tiny,
            padding: `4mm ${right}mm 5mm ${left}mm`,
            gap: '6mm',
            background: design.ink,
            color: '#d1d5db',
          }}
        >
          <span>{companyName}</span>
          <span>{pageOf}</span>
        </footer>
      );

    case 'split':
      return (
        <footer
          className="relative flex items-center justify-between"
          style={{
            ...tiny,
            margin: `0 ${right}mm 0 ${left}mm`,
            padding: '3mm 0 9mm',
            gap: '6mm',
            borderTop: `0.6pt solid ${design.accent}`,
            color: design.muted,
          }}
        >
          <span>{joined(reach, '   ·   ')}</span>
          <span style={{ flexShrink: 0 }}>{pageOf}</span>
        </footer>
      );

    case 'ribbon':
      // Left padding clears the folded corner in the bottom-left.
      return (
        <footer
          className="relative text-right"
          style={{ ...tiny, padding: `0 ${right}mm 10mm 36mm`, color: design.muted }}
        >
          {joined([registration, pageOf])}
        </footer>
      );

    default:
      // 'classic', 'rail' and 'watermark': a rule, then one centred line.
      return (
        <footer
          className="relative text-center"
          style={{
            ...tiny,
            margin: `0 ${right}mm 0 ${left}mm`,
            padding: '3mm 0 9mm',
            borderTop: `0.5pt ${design.layout === 'watermark' ? 'dotted' : 'solid'} ${design.accent}`,
            color: design.muted,
          }}
        >
          {joined([registration, pageOf]) || companyName}
        </footer>
      );
  }
}
