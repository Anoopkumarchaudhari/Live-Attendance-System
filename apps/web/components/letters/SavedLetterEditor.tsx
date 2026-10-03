'use client';

import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { LETTER_LIMITS, SavedLetterEditRequest } from '@liveattendance/shared';
import { authedFetch } from '../../lib/useApi';
import {
  LETTER_LABEL,
  SIGNER_OPTIONS,
  paragraphsOf,
  textOf,
  type FilledPage,
  type LetterKind,
  type LetterSigner,
  type LetterSigning,
  type SavedLetter,
} from '../../lib/letters';
import { Card } from '../ui/primitives';
import { Field, FieldRow, Select, Textarea } from '../ui/Form';
import { useAlert } from '../ui/AlertDialog';
import { SwapText } from '../motion/Enter';
import { LetterDocument } from './LetterDocument';
import { ScaledLetter } from './ScaledLetter';

/**
 * Correcting a letter that has already been saved.
 *
 * WHAT IS EDITED IS THE LETTER ITSELF — its finished words. There are no blanks here and
 * no employee record behind the boxes: a saved letter was filled in when it was saved, so
 * the form shows "Dear Rohit Kumar" and "₹18,000.00" as plain text, and whatever is typed
 * is exactly what the letter will say. That is the difference from the Design screen,
 * which edits the wording every FUTURE letter starts from, and from the Make screen, which
 * fills that wording for one person.
 *
 * WHAT CANNOT BE EDITED: who the letter is for, its letterhead and its design. A letter
 * for somebody else, or in another design, is a different letter — made on the Make
 * screen and saved as its own entry, leaving this one as it was.
 *
 * THE PREVIEW BESIDE THE FORM IS THE REAL DOCUMENT, redrawn as the owner types, so a
 * correction that pushes a page past the end of its sheet shows the red line straight
 * away rather than at the printer.
 *
 * NOTHING IS SAVED UNTIL "SAVE CHANGES". Cancel leaves the letter exactly as it was.
 */

interface DraftField {
  id: number;
  label: string;
  value: string;
}
interface DraftPage {
  id: number;
  heading: string;
  /** The page's paragraphs as one piece of text, a blank line between each. */
  text: string;
  signer: LetterSigner;
  fields: DraftField[];
}

export function SavedLetterEditor({
  kind,
  letter,
  logoUrl,
  signing,
  onSaved,
  onCancel,
}: {
  kind: LetterKind;
  letter: SavedLetter;
  logoUrl: string | null;
  /** For the two images, which are today's — see SavedLetters. */
  signing: LetterSigning;
  /** The corrected letter is stored; the list and the opened copy need re-reading. */
  onSaved: () => void;
  onCancel: () => void;
}) {
  const alert = useAlert();
  const label = LETTER_LABEL[kind];

  // Ids for the draft's rows — a ref, so handing one out is not itself a render.
  const nextId = useRef(1);
  const newId = () => nextId.current++;
  const toDraft = (page: FilledPage): DraftPage => ({
    id: newId(),
    heading: page.heading,
    text: textOf(page.paragraphs),
    signer: page.signer,
    fields: page.fields.map((field) => ({ id: newId(), ...field })),
  });

  const [pages, setPages] = useState<DraftPage[]>(() => letter.pages.map(toDraft));
  const [signatoryName, setSignatoryName] = useState(letter.signatoryName);
  const [signatoryTitle, setSignatoryTitle] = useState(letter.signatoryTitle);
  const [saving, setSaving] = useState(false);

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
   * The letter as it will be stored: the draft without its ids, the text divided back
   * into paragraphs, and the field rows nobody filled in left out.
   *
   * A FIELD WITH NO VALUE IS DROPPED, the same rule the Make screen follows: a label over
   * an empty space is not something to print on a letter.
   */
  const outgoing = useMemo(
    () => ({
      pages: pages.map((page): FilledPage => ({
        heading: page.heading.trim(),
        paragraphs: paragraphsOf(page.text),
        fields: page.fields
          .filter((field) => field.label.trim() !== '' && field.value.trim() !== '')
          .map(({ label: fieldLabel, value }) => ({
            label: fieldLabel.trim(),
            value: value.trim(),
          })),
        signer: page.signer,
      })),
      signatoryName: signatoryName.trim(),
      signatoryTitle: signatoryTitle.trim(),
    }),
    [pages, signatoryName, signatoryTitle],
  );

  // The preview lags the typing by a moment, so the text box never waits on a full sheet
  // of A4 being laid out again — the same arrangement as the Design screen.
  const previewed = useDeferredValue(outgoing);

  async function save(event: React.FormEvent) {
    event.preventDefault();

    const parsed = SavedLetterEditRequest.safeParse(outgoing);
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
    const done = await alert.run(async () => {
      await authedFetch(`/owner/letters/${kind}/saved/${letter.id}`, {
        method: 'PUT',
        body: parsed.data,
      });
      return true;
    });
    setSaving(false);
    if (!done) return;

    onSaved();
    alert.show({
      tone: 'success',
      title: 'Changes saved',
      message: `The saved ${label.lower} for ${letter.employeeName} has been updated, and is marked as edited in the list.`,
    });
  }

  return (
    <form onSubmit={save} className="grid gap-6 xl:grid-cols-[minmax(0,28rem)_minmax(0,1fr)]">
      <div className="space-y-6">
        <Card title={`Edit — ${letter.employeeName}`}>
          <p className="text-body text-ink3">
            You are changing this saved letter only. The {label.lower} you designed, and{' '}
            {letter.employeeName}&rsquo;s record, are not affected.
          </p>
          <div className="mt-4">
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
              />
            </FieldRow>
          </div>
        </Card>

        {pages.map((page, index) => (
          <Card
            key={page.id}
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
              <Textarea
                label="Text"
                value={page.text}
                onChange={(text) => patchPage(page.id, { text })}
                rows={12}
                hint="Leave an empty line between paragraphs. A numbered title on its own line, with its text directly under it, is printed in bold."
              />
              <Select
                label="Who signs this page"
                value={page.signer}
                onChange={(signer) => {
                  // The control's own placeholder option sends '', which is not a signer.
                  if (signer) patchPage(page.id, { signer: signer as LetterSigner });
                }}
                options={SIGNER_OPTIONS}
              />

              {page.fields.length > 0 && (
                <div className="space-y-3 border-t border-line pt-4">
                  <p className="text-label font-medium text-ink2">Fields</p>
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
                          />
                          <Field
                            label="Value"
                            value={field.value}
                            onChange={(value) => patchField(page.id, field.id, { value })}
                            maxLength={2000}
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
                onClick={() =>
                  patchPage(page.id, {
                    fields: [...page.fields, { id: newId(), label: '', value: '' }],
                  })
                }
                className="btn btn-secondary btn-sm"
              >
                Add field
              </button>
            </div>
          </Card>
        ))}

        <button
          type="button"
          disabled={pages.length >= LETTER_LIMITS.pages}
          onClick={() =>
            setPages((current) => [
              ...current,
              { id: newId(), heading: '', text: '', signer: 'none', fields: [] },
            ])
          }
          className="btn btn-secondary btn-sm"
        >
          Add page at the end
        </button>

        <div className="flex items-center gap-3 border-t border-line pt-4">
          <button type="submit" disabled={saving} className="btn btn-primary">
            <SwapText value={saving ? 'saving' : 'idle'} widest="Saving…">
              {saving ? 'Saving…' : 'Save changes'}
            </SwapText>
          </button>
          <button type="button" disabled={saving} onClick={onCancel} className="btn btn-ghost">
            Cancel
          </button>
        </div>
      </div>

      <div className="min-w-0">
        <p className="mb-3 text-label text-ink3">
          The letter as it will read once you save. A red line across a page means it no longer
          fits on one sheet.
        </p>
        <div className="overflow-hidden rounded-card border border-line bg-raised p-3 sm:p-5">
          <ScaledLetter>
            <LetterDocument
              design={letter.design}
              letterhead={letter.letterhead}
              logoUrl={logoUrl}
              pages={previewed.pages}
              owner={{
                signatureUrl: signing.signatureUrl,
                stampUrl: signing.stampUrl,
                name: previewed.signatoryName,
                title: previewed.signatoryTitle,
              }}
              employee={{ name: letter.employeeName, signatureUrl: null }}
            />
          </ScaledLetter>
        </div>
      </div>
    </form>
  );
}
