'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { authedFetch, formatMoney, invalidate, useApi } from '../../lib/useApi';
import { formatDate } from '../../lib/dates';
import {
  KNOWN_BLANKS,
  LETTER_LABEL,
  blankLabel,
  blanksIn,
  blanksInPages,
  fillPages,
  fillText,
  recipientValues,
  type LetterKind,
  type LetterPage,
  type LetterProfile,
  type LetterRecipient,
  type LetterSigning,
  type LetterTemplate,
} from '../../lib/letters';
import { Card } from '../ui/primitives';
import { Field, FieldRow, Select } from '../ui/Form';
import { useAlert } from '../ui/AlertDialog';
import { LetterDocument } from './LetterDocument';
import { LetterPrintHost } from './LetterPrintHost';
import { LetterPrintPage } from './LetterPrintPage';
import { ScaledLetter } from './ScaledLetter';
import { SigningImage } from './SigningImage';
import { letterImagePng } from './letterImage';
import { printLetter } from './printLetter';

/**
 * "Make offer letter" — the saved wording, filled in for one person, and printed.
 *
 * CHOOSE AN EMPLOYEE AND MOST OF IT IS DONE. Their record fills every blank the console
 * knows — name, ID, department, joining date, salary — and what is left is the handful of
 * things a record does not hold: the designation being offered, a last working day.
 *
 * EVERYTHING IT FILLS IN CAN BE CHANGED, for this letter only. A record is what is true in
 * the console today; a letter sometimes has to say something else — the salary being
 * OFFERED rather than the one on file, a joining date not entered yet. Nothing typed here
 * is written back to the employee.
 *
 * NOTHING IS SAVED AT ALL, in fact. The letter is printed by the browser, like a payslip,
 * and exists afterwards as the PDF or the sheet of paper. That is deliberate (see 0029):
 * a stored letter would be a second copy of a person's pay and address to keep safe.
 */

interface RosterRow {
  id: string;
  name: string;
  employeeCode: string | null;
  status: string;
}

/** The blanks this screen can fill from a record — everything else it has to ask for. */
const KNOWN_KEYS: ReadonlySet<string> = new Set(KNOWN_BLANKS.map((blank) => blank.key));

export function LetterMaker({
  kind,
  profile,
  template,
  signing,
  timezone,
}: {
  kind: LetterKind;
  profile: LetterProfile;
  template: LetterTemplate;
  signing: LetterSigning;
  /** The company's zone, so "today" on the letter is the company's today. */
  timezone: string;
}) {
  const alert = useAlert();
  const label = LETTER_LABEL[kind];

  /*
   * A LEAVING LETTER IS USUALLY FOR SOMEBODY ALREADY TAKEN OFF THE ROSTER, so that kind
   * asks for removed people too. An offer letter has no use for them, and a list padded
   * with everybody who ever left is one an owner has to read past.
   */
  const roster = useApi<{ employees: RosterRow[] }>(
    kind === 'leaving' ? '/owner/employees?includeRemoved=true' : '/owner/employees',
  );

  const [employeeId, setEmployeeId] = useState('');
  const record = useApi<{ recipient: LetterRecipient }>(
    employeeId ? `/owner/letters/recipients/${employeeId}` : null,
  );
  // `useApi` keeps the last answer while the next one loads, so a record is only THE
  // record once its id matches the person now selected.
  const recipient = record.data?.recipient.id === employeeId ? record.data.recipient : null;

  /** What the owner typed over a blank, keyed like the blank. Missing means untouched. */
  const [typed, setTyped] = useState<Record<string, string>>({});
  /** What they typed over a fixed extra field, keyed `page:index`. */
  const [fieldTyped, setFieldTyped] = useState<Record<string, string>>({});
  /** Fields added for this one letter. They are printed on the first page. */
  const [added, setAdded] = useState<{ id: number; label: string; value: string }[]>([]);
  const nextId = useRef(1);

  /**
   * The employee's signature for this letter — an object URL, held in this tab only.
   *
   * NEVER UPLOADED. The owner's signature is stored because it goes on every letter; an
   * employee's goes on one, and storing it would mean the company keeping a reusable
   * image of each employee's signature — which is not something a person signing an
   * offer has agreed to. Left out, the letter prints a line for them to sign by hand.
   */
  const [employeeSignature, setEmployeeSignature] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [saving, setSaving] = useState(false);

  // An object URL holds the image in memory until it is revoked or the tab closes.
  useEffect(
    () => () => {
      if (employeeSignature) URL.revokeObjectURL(employeeSignature);
    },
    [employeeSignature],
  );

  function choose(id: string) {
    setEmployeeId(id);
    /*
     * EVERYTHING TYPED IS CLEARED WITH THE PERSON IT WAS TYPED FOR. Carrying one
     * employee's designation, salary or signature onto the next employee's letter is the
     * worst mistake this screen could make, and it would look entirely plausible on paper.
     */
    setTyped({});
    setFieldTyped({});
    setAdded([]);
    setEmployeeSignature(null);
  }

  const signatoryName = signing.signatoryName ?? profile.owner.name;

  const values = useMemo<Record<string, string>>(() => {
    const context = {
      companyName: template.letterhead.companyName,
      signatoryName,
      issueDate: formatDate(new Date().toISOString(), timezone),
    };
    const fromRecord = recipient
      ? recipientValues(recipient, context, {
          money: formatMoney,
          date: (day) => formatDate(day),
        })
      : {
          company_name: context.companyName,
          signatory_name: context.signatoryName,
          issue_date: context.issueDate,
        };
    return { ...fromRecord, ...typed };
  }, [recipient, template.letterhead.companyName, signatoryName, timezone, typed]);

  /** Every blank the wording uses, in the order the letter reads. */
  const blanks = useMemo(() => blanksInPages(template.pages), [template.pages]);

  /**
   * The extra fields the owner can set for this letter directly.
   *
   * ONLY THE ONES WITH NO BLANK IN THEM. A field whose value is `{{designation}}` is
   * already driven by the "Designation" box above; listing it again here would be a
   * second box for the same thing, and the two could be made to disagree.
   */
  const directFields = useMemo(
    () =>
      template.pages.flatMap((page, p) =>
        page.fields.flatMap((field, i) =>
          blanksIn(field.value).length === 0
            ? [{ key: `${p}:${i}`, page: p + 1, label: field.label, value: field.value }]
            : [],
        ),
      ),
    [template.pages],
  );

  const filled = useMemo(() => {
    const pages: LetterPage[] = template.pages.map((page, p) => ({
      ...page,
      fields: [
        ...page.fields.map((field, i) => ({
          label: field.label,
          value: fieldTyped[`${p}:${i}`] ?? field.value,
        })),
        ...(p === 0
          ? added
              .filter((field) => field.label.trim() !== '')
              .map(({ label: fieldLabel, value }) => ({ label: fieldLabel, value }))
          : []),
      ],
    }));
    return fillPages(pages, values);
  }, [template.pages, fieldTyped, added, values]);

  const letter = {
    design: template.design,
    letterhead: template.letterhead,
    logoUrl: profile.company.logoUrl,
    pages: filled,
    owner: {
      signatureUrl: signing.signatureUrl,
      stampUrl: signing.stampUrl,
      name: signatoryName,
      title: signing.signatoryTitle ?? '',
    },
    employee: { name: values.employee_name ?? '', signatureUrl: employeeSignature },
  };

  /** The blanks still empty — named on screen, because on paper they are only a line. */
  const unfilled = blanks.filter((key) => !values[key]?.trim());

  async function pickEmployeeSignature(file: File) {
    setReading(true);
    await alert.run(async () => {
      setEmployeeSignature(URL.createObjectURL(await letterImagePng(file)));
    });
    setReading(false);
  }

  async function download() {
    setPreparing(true);
    await printLetter(`${label.title} - ${values.employee_name ?? ''}`.trim(), [
      letter.logoUrl,
      signing.signatureUrl,
      signing.stampUrl,
      employeeSignature,
    ]);
    setPreparing(false);
  }

  /**
   * Keeps this letter — as it is on screen right now — under "Saved".
   *
   * WHAT IS SENT IS THE FINISHED LETTER: the pages with their blanks already filled, the
   * letterhead and the design. Not the template and the values for the server to combine
   * again; the owner is looking at the result, and the result is what has to be kept.
   *
   * A SEPARATE BUTTON FROM DOWNLOAD, on purpose. Downloading is how a draft is checked —
   * print it, read it, fix the designation, print it again — and saving every one of
   * those would fill the list with letters nobody issued. Saving is the owner saying
   * "this is the one".
   *
   * THE EMPLOYEE'S SIGNATURE IS NOT SAVED, by the same rule as before: it is used for the
   * printout in hand and stored nowhere. The success message says so, so that nobody
   * opens the saved copy later and wonders where it went.
   */
  async function saveLetter() {
    if (!recipient) return;
    setSaving(true);
    await alert.run(async () => {
      await authedFetch(`/owner/letters/${kind}/saved`, {
        method: 'POST',
        body: {
          employeeId: recipient.id,
          design: letter.design,
          letterhead: letter.letterhead,
          pages: letter.pages,
          signatoryName: letter.owner.name,
          signatoryTitle: letter.owner.title,
        },
      });
      // The Saved list is a cached read; without this it would open on the list as it
      // was before this letter existed.
      invalidate(`/owner/letters/${kind}/saved`);
      alert.show({
        tone: 'success',
        title: `${label.title} saved`,
        message:
          `The ${label.lower} for ${recipient.name} is under “Saved ${label.lower}”, ` +
          'exactly as it is here.' +
          (employeeSignature
            ? ' The employee’s signature is not kept — download this copy now if you need it signed.'
            : ''),
      });
    });
    setSaving(false);
  }

  const options = (roster.data?.employees ?? []).map((employee) => ({
    value: employee.id,
    label:
      `${employee.name}${employee.employeeCode ? ` (${employee.employeeCode})` : ''}` +
      (employee.status === 'approved' ? '' : ` — ${employee.status}`),
  }));

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
      <div className="space-y-6">
        <Card title="Employee">
          <Select
            label="Who is this letter for"
            value={employeeId}
            onChange={choose}
            options={options}
            placeholder={roster.loading && !roster.data ? 'Loading…' : 'Select an employee'}
            required
          />
          {employeeId && !recipient && !record.error && (
            <p className="mt-3 text-label text-ink3">Fetching their record…</p>
          )}
          {recipient && (
            <p className="mt-3 text-label text-ink3">
              Filled in from {recipient.name}&rsquo;s record. Anything below can be changed for
              this letter; it does not change their record.
            </p>
          )}
        </Card>

        {recipient && (
          <>
            <Card title="Details in this letter">
              {blanks.length === 0 ? (
                <p className="text-body text-ink3">
                  This letter has no blanks to fill in. It prints exactly as it was written.
                </p>
              ) : (
                <div className="space-y-4">
                  {blanks.map((key) => (
                    <Field
                      key={key}
                      label={blankLabel(key)}
                      value={values[key] ?? ''}
                      onChange={(value) =>
                        setTyped((current) => ({ ...current, [key]: value }))
                      }
                      maxLength={300}
                      hint={
                        // Said only for the ones the record should have had: it tells the
                        // owner the gap is in the record, not in this screen.
                        KNOWN_KEYS.has(key) && !values[key]?.trim()
                          ? 'Not on their record. Type it here, or leave it to be written in by hand.'
                          : undefined
                      }
                    />
                  ))}
                </div>
              )}

              {directFields.length > 0 && (
                <div className="mt-6 space-y-4 border-t border-line pt-4">
                  <p className="text-label font-medium text-ink2">Extra fields</p>
                  {directFields.map((field) => (
                    <Field
                      key={field.key}
                      label={
                        template.pages.length > 1
                          ? `${field.label} (page ${field.page})`
                          : field.label
                      }
                      value={fieldTyped[field.key] ?? fillText(field.value, values)}
                      onChange={(value) =>
                        setFieldTyped((current) => ({ ...current, [field.key]: value }))
                      }
                      maxLength={300}
                      hint={
                        (fieldTyped[field.key] ?? field.value).trim() === ''
                          ? 'Left empty, this field is not printed.'
                          : undefined
                      }
                    />
                  ))}
                </div>
              )}

              <div className="mt-6 space-y-3 border-t border-line pt-4">
                <p className="text-label font-medium text-ink2">
                  Anything else for this letter
                </p>
                {added.map((field) => (
                  <div key={field.id} className="flex items-end gap-2">
                    <div className="min-w-0 flex-1">
                      <FieldRow>
                        <Field
                          label="Field name"
                          value={field.label}
                          onChange={(fieldLabel) =>
                            setAdded((current) =>
                              current.map((f) =>
                                f.id === field.id ? { ...f, label: fieldLabel } : f,
                              ),
                            )
                          }
                          maxLength={60}
                          placeholder="Probation period"
                        />
                        <Field
                          label="Value"
                          value={field.value}
                          onChange={(value) =>
                            setAdded((current) =>
                              current.map((f) => (f.id === field.id ? { ...f, value } : f)),
                            )
                          }
                          maxLength={300}
                          placeholder="Three months"
                        />
                      </FieldRow>
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove the field ${field.label || 'with no name'}`}
                      onClick={() =>
                        setAdded((current) => current.filter((f) => f.id !== field.id))
                      }
                      className="btn btn-ghost btn-sm mb-0.5"
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setAdded((current) => [
                      ...current,
                      { id: nextId.current++, label: '', value: '' },
                    ])
                  }
                  className="btn btn-secondary btn-sm"
                >
                  Add another field
                </button>
                <p className="text-label text-ink3">
                  Added to the first page of this letter only. To have it on every letter, add
                  it under Design {label.lower}.
                </p>
              </div>
            </Card>

            <Card title="Employee's signature">
              <SigningImage
                title={`${recipient.name}'s signature`}
                description="Optional. Used for this letter only and not saved. Leave it out and the letter prints a line for them to sign by hand."
                url={employeeSignature}
                busy={reading}
                onPick={(file) => void pickEmployeeSignature(file)}
                onRemove={() => setEmployeeSignature(null)}
              />
            </Card>
          </>
        )}
      </div>

      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-body text-ink3">
            {recipient
              ? unfilled.length > 0
                ? `Still empty, and printed as a line to fill in by hand: ${unfilled
                    .map(blankLabel)
                    .join(', ')}.`
                : 'Every blank is filled in. This is the letter as it will print.'
              : 'Choose an employee to fill in the letter.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!recipient || saving}
              title={recipient ? undefined : 'Choose an employee first.'}
              onClick={() => void saveLetter()}
              className="btn btn-secondary"
            >
              {saving ? 'Saving…' : `Save ${label.lower}`}
            </button>
            <button
              type="button"
              disabled={!recipient || preparing}
              // §4.6: a disabled button never renders without a reason — it is the
              // sentence to its left, as well as the tooltip.
              title={recipient ? undefined : 'Choose an employee first.'}
              onClick={() => void download()}
              className="btn btn-primary"
            >
              {preparing ? 'Preparing…' : `Download ${label.lower}`}
            </button>
          </div>
        </div>

        <div className="overflow-hidden rounded-card border border-line bg-raised p-3 sm:p-5">
          <ScaledLetter>
            <LetterDocument {...letter} />
          </ScaledLetter>
        </div>
      </div>

      {/*
       * The letter itself, for the printer — portalled to the body so the `print:hidden`
       * around this screen cannot switch it off, and LAID OUT off-screen rather than
       * hidden, so each page can measure itself and fit its sheet exactly as the preview
       * beside it does (see LetterPrintHost). MOUNTED AS SOON AS THERE IS SOMEBODY TO
       * PRINT IT FOR, not on the button press, so its images are already loaded and its
       * pages already fitted when Download is pressed.
       */}
      {recipient && (
        <LetterPrintHost>
          {/* The margin-less A4 page the letter prints on — mounted with it, and only
              with it, so no other document on any other screen inherits the rule. */}
          <LetterPrintPage />
          <LetterDocument {...letter} />
        </LetterPrintHost>
      )}
    </div>
  );
}
