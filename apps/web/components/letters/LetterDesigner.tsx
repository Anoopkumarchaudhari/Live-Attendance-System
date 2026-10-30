'use client';

import Link from 'next/link';
import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { LETTER_LIMITS, LetterTemplateRequest } from '@liveattendance/shared';
import { authedFetch } from '../../lib/useApi';
import {
  KNOWN_BLANKS,
  LETTER_LABEL,
  SIGNER_OPTIONS,
  blankLabel,
  blankPage,
  blanksToAsk,
  defaultPages,
  fillPages,
  letterheadFromProfile,
  pageFit,
  previewValue,
  previewValues,
  type LetterKind,
  type LetterLetterhead,
  type LetterPage,
  type LetterPayload,
  type LetterProfile,
  type LetterSigner,
  type LetterSigning,
} from '../../lib/letters';
import { Card } from '../ui/primitives';
import { CONTROL, Field, FieldRow, Select, Textarea } from '../ui/Form';
import { useAlert } from '../ui/AlertDialog';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { SwapText } from '../motion/Enter';
import { LetterDesignGallery } from './LetterDesignGallery';
import { SigningImage } from './SigningImage';
import { uploadLetterImage } from './letterImage';

/**
 * "Design offer letter" — the owner writes what the letter says.
 *
 * THREE THINGS ARE EDITED HERE AND ONE IS NOT. The company details at the top of the page,
 * the signature and stamp at the foot of it, and the pages in between are all the owner's.
 * The DESIGN — the layout those are drawn in — is one of ten, and all this screen can do
 * to it is choose.
 *
 * IT STARTS FULL, NOT EMPTY. The first time this opens there is a complete, ordinary
 * letter already in it (lib/letters `defaultPages`) and the company details are already
 * filled from the profile. Somebody who has never written a template can press Submit on
 * what is there and have a working letter, then come back and make it theirs.
 *
 * A DRAFT, SAVED AS A WHOLE. Nothing here reaches the server until Submit — except the
 * two images, which are uploads rather than typing and are stored the moment they are
 * picked, the way the logo is.
 */

/** A page while it is being edited: the stored shape plus ids React can key on. */
interface DraftField {
  id: number;
  label: string;
  value: string;
}
interface DraftPage {
  id: number;
  heading: string;
  body: string;
  signer: LetterSigner;
  fields: DraftField[];
}

export function LetterDesigner({
  kind,
  profile,
  payload,
  onSigningChanged,
  onSaved,
}: {
  kind: LetterKind;
  profile: LetterProfile;
  payload: LetterPayload;
  /** A signature or stamp was stored — the screen around this refetches its links. */
  onSigningChanged: (signing: LetterSigning) => void;
  /** The wording was saved. */
  onSaved: () => void;
}) {
  const alert = useAlert();
  const label = LETTER_LABEL[kind];
  const saved = payload.template;

  /*
   * Ids for the draft's rows. A ref and not state: handing out the next number must not
   * itself cause a render, and it must survive every render in between.
   */
  const nextId = useRef(1);
  const newId = () => nextId.current++;
  const toDraft = (page: LetterPage): DraftPage => ({
    id: newId(),
    heading: page.heading,
    body: page.body,
    signer: page.signer,
    fields: page.fields.map((field) => ({ id: newId(), ...field })),
  });

  const fromProfile = useMemo(() => letterheadFromProfile(profile), [profile]);

  const [letterhead, setLetterhead] = useState<LetterLetterhead>(
    saved?.letterhead ?? fromProfile,
  );
  const [editingDetails, setEditingDetails] = useState(false);
  const [pages, setPages] = useState<DraftPage[]>(() =>
    (saved?.pages ?? defaultPages(kind)).map(toDraft),
  );
  const [design, setDesign] = useState(saved?.design ?? 1);
  /*
   * The name under the signature defaults to the owner's own — they are, nearly always,
   * the person signing — and stays editable for the company where it is a director or an
   * HR head instead.
   */
  const [signatoryName, setSignatoryName] = useState(
    payload.signing.signatoryName ?? profile.owner.name,
  );
  const [signatoryTitle, setSignatoryTitle] = useState(payload.signing.signatoryTitle ?? '');
  const [uploading, setUploading] = useState<'signatureKey' | 'stampKey' | null>(null);
  const [saving, setSaving] = useState(false);
  /** Asking before the pages are replaced with the standard letter — see the button. */
  const [resetting, setResetting] = useState(false);

  const setHead = (key: keyof LetterLetterhead) => (value: string) =>
    setLetterhead((current) => ({ ...current, [key]: value }));

  /**
   * Puts a new, empty page IN FRONT OF the page currently at `index` — or at the very end
   * when `index` is the number of pages.
   *
   * "Add page" used to mean only "add at the end", and a letter is not written in order:
   * the page somebody realises they need is nearly always one in the middle — a clause
   * between the terms and the signatures. Appending it and having no way to move it up
   * meant retyping every page after it.
   *
   * The draft is built OUTSIDE the state updater on purpose. It hands out ids from a ref,
   * and an updater may be run twice; inside one, the same press would consume two ids.
   */
  const addPageAt = (index: number) => {
    const page = toDraft(blankPage());
    setPages((current) => [...current.slice(0, index), page, ...current.slice(index)]);
  };
  const full = pages.length >= LETTER_LIMITS.pages;

  const patchPage = (id: number, patch: Partial<DraftPage>) =>
    setPages((current) =>
      current.map((page) => (page.id === id ? { ...page, ...patch } : page)),
    );

  const patchField = (pageId: number, fieldId: number, patch: Partial<DraftField>) =>
    setPages((current) =>
      current.map((page) =>
        page.id === pageId
          ? {
              ...page,
              fields: page.fields.map((field) =>
                field.id === fieldId ? { ...field, ...patch } : field,
              ),
            }
          : page,
      ),
    );

  /**
   * What will be sent — the draft without its ids, and without the rows nobody filled in.
   *
   * AN UNTOUCHED "ADD EXTRA FIELD" ROW IS DROPPED, not rejected. Pressing the button and
   * then thinking better of it should not be an error on Submit; a row with a value and
   * no name still is, because that is somebody's work about to be lost.
   */
  const outgoing = useMemo(
    () => ({
      design,
      letterhead,
      pages: pages.map(({ heading, body, signer, fields }) => ({
        heading,
        body,
        signer,
        fields: fields
          .filter((field) => field.label.trim() !== '' || field.value.trim() !== '')
          .map(({ label: fieldLabel, value }) => ({ label: fieldLabel, value })),
      })),
    }),
    [design, letterhead, pages],
  );

  /*
   * THE TEN PREVIEWS LAG THE TYPING, on purpose. Each is a full sheet of A4, and ten of
   * them re-laid out on every keystroke is what makes a text box feel like it is
   * dragging. A deferred value lets the box keep up and the gallery catch up a moment
   * later — which is the right way round for a preview.
   */
  const previewed = useDeferredValue(outgoing);
  const previewLetter = useMemo(
    () => ({
      letterhead: previewed.letterhead,
      logoUrl: profile.company.logoUrl,
      pages: fillPages(
        previewed.pages,
        previewValues(profile, {
          companyName: previewed.letterhead.companyName,
          signatoryName,
        }),
        previewValue,
      ),
      owner: {
        signatureUrl: payload.signing.signatureUrl,
        stampUrl: payload.signing.stampUrl,
        name: signatoryName,
        title: signatoryTitle,
      },
      // The owner's own name under the employee's line — see `previewValues`.
      employee: { name: profile.owner.name, signatureUrl: null },
    }),
    [previewed, profile, payload.signing, signatoryName, signatoryTitle],
  );

  /** The blanks this letter uses that the console cannot fill — shown so they are no surprise. */
  const asked = blanksToAsk(outgoing.pages);

  async function setImage(which: 'signatureKey' | 'stampKey', file: File | null) {
    setUploading(which);
    await alert.run(async () => {
      const key = file ? await uploadLetterImage(file) : null;
      const result = await authedFetch<{ signing: LetterSigning }>('/owner/letters/signing', {
        method: 'PUT',
        body: { [which]: key },
      });
      onSigningChanged(result.signing);
    });
    setUploading(null);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();

    /*
     * THE SAME SCHEMA THE SERVER RUNS, run here first. It is what turns "page 3, field 2
     * has no name" into a sentence shown beside the form, instead of a 400 the owner has
     * to interpret after a round trip.
     */
    const parsed = LetterTemplateRequest.safeParse(outgoing);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const pageNumber =
        issue?.path[0] === 'pages' && typeof issue.path[1] === 'number'
          ? ` (page ${issue.path[1] + 1})`
          : '';
      alert.show({
        tone: 'error',
        title: 'The letter is not ready to save',
        message: `${issue?.message ?? 'Check the letter and try again.'}${pageNumber}`,
      });
      return;
    }

    setSaving(true);
    const ok = await alert.run(async () => {
      await authedFetch(`/owner/letters/${kind}`, { method: 'PUT', body: parsed.data });
      // The name under the signature belongs to the signing row, which both kinds of
      // letter share — so it is its own request, sent with the wording it was typed beside.
      const result = await authedFetch<{ signing: LetterSigning }>('/owner/letters/signing', {
        method: 'PUT',
        body: { signatoryName, signatoryTitle },
      });
      onSigningChanged(result.signing);
      return true;
    });
    setSaving(false);
    if (ok) onSaved();
  }

  return (
    <form onSubmit={submit} className="space-y-6">
      {/* ------------------------------------------------------------------ */}
      <Card
        title="Company details"
        meta="From your profile"
        actions={
          <button
            type="button"
            onClick={() => setEditingDetails((open) => !open)}
            className="btn btn-secondary btn-sm"
          >
            {editingDetails ? 'Done' : 'Edit'}
          </button>
        }
      >
        <p className="text-body text-ink3">
          These are printed at the top of every {label.lower}. They were filled in from your
          profile; changing them here changes the letter only.
        </p>

        <div className="mt-4 flex flex-wrap items-start gap-4">
          <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-ctl border border-line bg-white">
            {profile.company.logoUrl ? (
              <img
                src={profile.company.logoUrl}
                alt={`${profile.company.name} logo`}
                className="h-full w-full object-contain p-1.5"
              />
            ) : (
              <span className="px-1 text-center text-label text-ink3">No logo</span>
            )}
          </div>
          <p className="min-w-0 flex-1 text-label text-ink3">
            {profile.company.logoUrl
              ? 'Your company logo. '
              : 'No logo yet — the letter prints without one. '}
            {/* One logo, one place to change it: a second upload here would be a second
                mark to keep in step with the payslip and the console header. */}
            <Link href="/owner/profile" className="link-aurora">
              {profile.company.logoUrl
                ? 'Change it on your profile'
                : 'Add one on your profile'}
            </Link>
            .
          </p>
        </div>

        {editingDetails ? (
          <div className="mt-4 space-y-4">
            <Field
              label="Company name"
              value={letterhead.companyName}
              onChange={setHead('companyName')}
              required
              maxLength={120}
            />
            <Textarea
              label="Address"
              value={letterhead.address}
              onChange={setHead('address')}
              optional
              rows={3}
              maxLength={400}
              hint="One line of the address on each line."
            />
            <FieldRow>
              <Field
                label="Phone"
                value={letterhead.phone}
                onChange={setHead('phone')}
                optional
                inputMode="tel"
                maxLength={40}
              />
              <Field
                label="Email"
                value={letterhead.email}
                onChange={setHead('email')}
                optional
                inputMode="email"
                maxLength={120}
              />
            </FieldRow>
            <FieldRow>
              <Field
                label="Website"
                value={letterhead.website}
                onChange={setHead('website')}
                optional
                maxLength={120}
              />
              <Field
                label="Registration line"
                value={letterhead.registration}
                onChange={setHead('registration')}
                optional
                maxLength={120}
                hint="GSTIN, CIN or anything else you print on letters."
              />
            </FieldRow>
            <button
              type="button"
              onClick={() => setLetterhead(fromProfile)}
              className="btn btn-ghost btn-sm"
            >
              Use my profile details again
            </button>
          </div>
        ) : (
          <dl className="mt-4 space-y-2 text-body">
            <Row label="Company name" value={letterhead.companyName} />
            <Row label="Address" value={letterhead.address} />
            <Row label="Phone" value={letterhead.phone} />
            <Row label="Email" value={letterhead.email} />
            <Row label="Website" value={letterhead.website} />
            <Row label="Registration line" value={letterhead.registration} />
          </dl>
        )}
      </Card>

      {/* ------------------------------------------------------------------ */}
      <Card title="Signature and stamp" meta="Owner">
        <p className="text-body text-ink3">
          Printed at the foot of every page the owner signs, on both the offer letter and the
          leaving letter. Leave them out and the letter prints with a space to sign and stamp
          by hand.
        </p>

        <div className="mt-4 grid gap-6 lg:grid-cols-2">
          <SigningImage
            title="Owner's signature"
            description="A photo or scan of the signature on white paper. The paper is removed for you."
            url={payload.signing.signatureUrl}
            busy={uploading === 'signatureKey'}
            onPick={(file) => void setImage('signatureKey', file)}
            onRemove={() => void setImage('signatureKey', null)}
          />
          <SigningImage
            title="Company stamp"
            description="A photo or scan of the stamp on white paper. It is printed across the signature."
            url={payload.signing.stampUrl}
            busy={uploading === 'stampKey'}
            onPick={(file) => void setImage('stampKey', file)}
            onRemove={() => void setImage('stampKey', null)}
          />
        </div>

        <div className="mt-6">
          <FieldRow>
            <Field
              label="Name under the signature"
              value={signatoryName}
              onChange={setSignatoryName}
              optional
              maxLength={80}
            />
            <Field
              label="Designation"
              value={signatoryTitle}
              onChange={setSignatoryTitle}
              optional
              maxLength={80}
              placeholder="Director"
            />
          </FieldRow>
        </div>
      </Card>

      {/* ------------------------------------------------------------------ */}
      {pages.map((page, index) => (
        /*
         * EACH PAGE WITH THE GAP ABOVE IT. The pair is one keyed block so that inserting
         * a page moves the cards below it rather than remounting them — a remount would
         * throw away the cursor of whoever is typing further down.
         */
        <div key={page.id} className="space-y-3">
          {/*
           * THE GAP IS WHERE A PAGE GOES IN. One of these sits above every page, so
           * there is a place to add one before the first page and between any two; the
           * button below the list adds one after the last. Each says where it adds, to a
           * screen reader as well, since "Add a page here" means nothing without the
           * layout around it.
           */}
          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="h-px flex-1 border-t border-dashed border-line"
            />
            <button
              type="button"
              disabled={full}
              // §4.6 — a disabled button says why. The count is repeated at the foot of
              // the list for anybody who never hovers.
              title={
                full ? `A letter can have up to ${LETTER_LIMITS.pages} pages.` : undefined
              }
              aria-label={
                index === 0
                  ? 'Add a page before page 1'
                  : `Add a page between page ${index} and page ${index + 1}`
              }
              onClick={() => addPageAt(index)}
              className="btn btn-ghost btn-sm"
            >
              + Add a page here
            </button>
            <span
              aria-hidden="true"
              className="h-px flex-1 border-t border-dashed border-line"
            />
          </div>

          <Card
            title={`Page ${index + 1}`}
            actions={
              pages.length > 1 ? (
                <button
                  type="button"
                  onClick={() =>
                    setPages((current) => current.filter((p) => p.id !== page.id))
                  }
                  className="btn btn-ghost btn-sm"
                >
                  Remove page
                </button>
              ) : undefined
            }
          >
            <div className="space-y-4">
              <Field
                label="Heading"
                value={page.heading}
                onChange={(heading) => patchPage(page.id, { heading })}
                optional
                maxLength={LETTER_LIMITS.heading}
              />

              <BodyEditor
                value={page.body}
                onChange={(body) => patchPage(page.id, { body })}
              />

              {/*
               * VERY FULL, said here and now, beside the box it is about.
               *
               * A full page is set in smaller type automatically, and the previews
               * further down show exactly what happens: a page that still does not fit
               * has a red line drawn across it where the sheet ends. But that is a
               * scroll away, and somebody pasting two pages of terms into one box
               * should hear about it while the box is still in front of them.
               *
               * AN ESTIMATE, and worded as one — "may", not "will". The preview
               * measures the real page and is the one to believe; this only says when
               * it is worth going to look.
               *
               * Read from the PREVIEW's copy of the page, which has sample values in
               * its blanks: a blank's own name is far shorter than what replaces it.
               */}
              {previewLetter.pages[index] &&
                pageFit(previewLetter.pages[index]) === 'overflow' && (
                  <p
                    role="status"
                    className="rounded-ctl border border-warn/40 bg-warn-soft/12 px-4 py-3 text-body text-ink"
                  >
                    <span className="font-medium">This page is very full.</span> It may not fit
                    on one sheet. Check the preview below: if a red line is drawn across this
                    page, move the text under the line to a new page with &ldquo;Add a page
                    here&rdquo;.
                  </p>
                )}

              <Select
                label="Who signs this page"
                value={page.signer}
                onChange={(signer) => {
                  // The control's own placeholder option sends '', which is not a signer.
                  if (signer) patchPage(page.id, { signer: signer as LetterSigner });
                }}
                options={SIGNER_OPTIONS}
                hint="The signature is printed at the foot of the page, in a place kept for it."
              />

              {page.fields.length > 0 && (
                <div className="space-y-3 border-t border-line pt-4">
                  <p className="text-label font-medium text-ink2">Extra fields</p>
                  {page.fields.map((field) => (
                    <div key={field.id} className="flex items-end gap-2">
                      <div className="min-w-0 flex-1">
                        <FieldRow>
                          <Field
                            label="Field name"
                            value={field.label}
                            onChange={(fieldLabel) =>
                              patchField(page.id, field.id, { label: fieldLabel })
                            }
                            maxLength={LETTER_LIMITS.fieldLabel}
                            placeholder="Designation"
                          />
                          <Field
                            label="Value"
                            value={field.value}
                            onChange={(value) => patchField(page.id, field.id, { value })}
                            optional
                            maxLength={LETTER_LIMITS.fieldValue}
                            placeholder="Leave empty to fill in for each letter"
                          />
                        </FieldRow>
                      </div>
                      <button
                        type="button"
                        aria-label={`Remove the field ${field.label || 'with no name'}`}
                        onClick={() =>
                          patchPage(page.id, {
                            fields: page.fields.filter((f) => f.id !== field.id),
                          })
                        }
                        className="btn btn-ghost btn-sm mb-0.5"
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <button
                type="button"
                disabled={page.fields.length >= LETTER_LIMITS.fieldsPerPage}
                onClick={() =>
                  patchPage(page.id, {
                    fields: [...page.fields, { id: newId(), label: '', value: '' }],
                  })
                }
                className="btn btn-secondary btn-sm"
              >
                Add extra field
              </button>
            </div>
          </Card>
        </div>
      ))}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={full}
          onClick={() => addPageAt(pages.length)}
          className="btn btn-secondary"
        >
          Add page at the end
        </button>
        {full && (
          <span className="text-label text-ink3">
            A letter can have up to {LETTER_LIMITS.pages} pages.
          </span>
        )}
        {/*
         * THE WAY BACK TO THE STANDARD LETTER.
         *
         * The ready-made letter is only what a NEW company starts from; once a letter
         * has been saved, the saved one is what opens here. So without this, an owner
         * who wants the standard wording back — or the standard wording as it is now,
         * after it was improved — would have to retype it. It asks first, because it
         * replaces every page, and it changes nothing on the server until Submit.
         */}
        <button
          type="button"
          onClick={() => setResetting(true)}
          className="btn btn-ghost btn-sm ml-auto"
        >
          Use the standard {label.lower}
        </button>
      </div>

      <ConfirmDialog
        open={resetting}
        destructive
        title={`Replace your pages with the standard ${label.lower}?`}
        message={
          'Every page below is replaced with the ready-made letter. Your company details, ' +
          'signature, stamp and chosen design are kept.' +
          '\n\nNothing is saved until you press Submit, so you can still leave this screen ' +
          'to keep the letter you have.'
        }
        confirmLabel="Replace pages"
        onConfirm={() => {
          setPages(defaultPages(kind).map(toDraft));
          setResetting(false);
        }}
        onCancel={() => setResetting(false)}
      />

      {asked.length > 0 && (
        <p className="rounded-ctl border border-line bg-raised px-4 py-3 text-body text-ink2">
          <span className="font-medium text-ink">You will be asked for these</span> each time
          you make a letter, because they are not on an employee&rsquo;s record:{' '}
          {asked.map(blankLabel).join(', ')}.
        </p>
      )}

      {/* ------------------------------------------------------------------ */}
      <Card title="Choose a design" meta="10 designs">
        <p className="mb-4 text-body text-ink3">
          Ten designs, each shown with your own logo, details and wording. Pick the one you
          want; the designs themselves cannot be changed.
        </p>
        <LetterDesignGallery letter={previewLetter} selected={design} onSelect={setDesign} />
      </Card>

      <div className="flex items-center gap-3 border-t border-line pt-4">
        <button type="submit" disabled={saving} className="btn btn-primary btn-lg">
          <SwapText value={saving ? 'saving' : 'idle'} widest="Saving…">
            {saving ? 'Saving…' : 'Submit'}
          </SwapText>
        </button>
        <span className="text-label text-ink3">
          Saves the {label.lower}. You can come back and change it at any time.
        </span>
      </div>
    </form>
  );
}

/**
 * The text of a page, with the blanks one tap away.
 *
 * WHY THERE ARE BUTTONS FOR THE BLANKS. `{{employee_name}}` is the only piece of syntax
 * on this screen, and the person using it runs a workshop, not a mail merge. They should
 * never have to type a brace or remember a name — so the blanks the console can fill are
 * a row of buttons, each of which puts the right text where the cursor is.
 *
 * ITS OWN TEXTAREA, rather than the shared one, for the cursor: inserting "at the caret"
 * needs the element, and the shared control does not hand it out.
 */
function BodyEditor({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const area = useRef<HTMLTextAreaElement>(null);

  function insert(key: string) {
    const blank = `{{${key}}}`;
    const element = area.current;
    // With no caret to read — the box was never focused — the blank goes on the end,
    // which is where somebody who has just finished a sentence expects it.
    const start = element?.selectionStart ?? value.length;
    const end = element?.selectionEnd ?? value.length;
    onChange(value.slice(0, start) + blank + value.slice(end));

    // After React has written the new value back, or the caret jumps to the end.
    requestAnimationFrame(() => {
      if (!element) return;
      element.focus();
      element.setSelectionRange(start + blank.length, start + blank.length);
    });
  }

  return (
    <div>
      <label className="block text-label font-medium text-ink2">
        Text
        <textarea
          ref={area}
          value={value}
          rows={12}
          maxLength={LETTER_LIMITS.body}
          onChange={(event) => onChange(event.target.value)}
          className={`${CONTROL} h-auto min-h-[220px] py-2.5 font-normal`}
        />
      </label>

      <p className="mt-2 text-label text-ink3">
        Tap to put a blank where your cursor is. It is filled in from the employee&rsquo;s
        record when you make a letter.
      </p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {KNOWN_BLANKS.map((blank) => (
          <button
            key={blank.key}
            type="button"
            onClick={() => insert(blank.key)}
            className="rounded-pill border border-line bg-raised px-2.5 py-1 text-label text-ink2 transition-colors duration-micro hover:border-brand-sub/60 hover:text-ink"
          >
            + {blank.label}
          </button>
        ))}
      </div>
      <p className="mt-2 text-label text-ink3">
        For anything else, type its name between double braces — {'{{designation}}'} — and you
        will be asked for it each time.
      </p>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="shrink-0 text-ink3">{label}</dt>
      <dd className="whitespace-pre-line text-right font-medium text-ink">{value || '—'}</dd>
    </div>
  );
}
