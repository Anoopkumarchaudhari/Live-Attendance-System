'use client';

import { useState } from 'react';
import { authedFetch, invalidate, useApi } from '../../lib/useApi';
import { formatDateTime } from '../../lib/dates';
import {
  LETTER_LABEL,
  type LetterKind,
  type LetterSigning,
  type SavedLetter,
  type SavedLetterSummary,
} from '../../lib/letters';
import { Card } from '../ui/primitives';
import { useAlert } from '../ui/AlertDialog';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { LetterDocument, LETTER_DESIGNS } from './LetterDocument';
import { LetterPrintHost } from './LetterPrintHost';
import { LetterPrintPage } from './LetterPrintPage';
import { SavedLetterEditor } from './SavedLetterEditor';
import { ScaledLetter } from './ScaledLetter';
import { printLetter } from './printLetter';
import { ListSkeleton } from '../ui/primitives';

/**
 * "Saved offer letter" — the letters this company has issued, to look at and print again.
 *
 * A SAVED LETTER IS SHOWN AS IT WAS SAVED. Its words, its fields and its design were
 * copied when it was saved (migration 0030), so what opens here is what was given to the
 * person — not the template as it reads today, and not their record as it stands today.
 * That is the reason to save one at all: "what did we offer Rohit in April" has an answer
 * that does not move.
 *
 * THE THREE IMAGES ARE TODAY'S — the logo, the owner's signature and the stamp. They are
 * not copied per letter (see 0030 for why), so a company that has changed its logo since
 * sees the new one on an old letter. The employee's own signature, if one was attached
 * when the letter was made, was never stored: a saved letter prints the line for it.
 *
 * THE LIST FIRST, THE LETTER ON REQUEST. The list carries names and dates only; the pages
 * of a letter are fetched when that letter is opened.
 */
export function SavedLetters({
  kind,
  logoUrl,
  signing,
  timezone,
}: {
  kind: LetterKind;
  /** The company's logo from the profile, as it is now. */
  logoUrl: string | null;
  /** The owner's signature and the stamp, as they are now. */
  signing: LetterSigning;
  timezone: string;
}) {
  const alert = useAlert();
  const label = LETTER_LABEL[kind];
  const base = `/owner/letters/${kind}/saved`;

  const list = useApi<{ letters: SavedLetterSummary[] }>(base);
  const [openId, setOpenId] = useState<string | null>(null);
  const opened = useApi<{ letter: SavedLetter }>(openId ? `${base}/${openId}` : null);
  // `useApi` keeps the last answer while the next loads, so a letter is only THE letter
  // once its id is the one that was asked for.
  const letter = opened.data?.letter.id === openId ? opened.data.letter : null;

  /**
   * Whether the opened letter is being EDITED rather than read. One letter is open at a
   * time and it is either shown or being corrected — never both, so there is no moment
   * where the preview on screen and the form beside it are two different versions.
   */
  const [editing, setEditing] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [removing, setRemoving] = useState<SavedLetterSummary | null>(null);
  const [busy, setBusy] = useState(false);

  if (list.loading && !list.data) return <ListSkeleton rows={4} label="Loading…" />;
  if (list.error) return <p className="text-body text-absent">{list.error}</p>;

  const letters = list.data?.letters ?? [];

  const document_ = letter && {
    design: letter.design,
    letterhead: letter.letterhead,
    logoUrl,
    pages: letter.pages,
    owner: {
      signatureUrl: signing.signatureUrl,
      stampUrl: signing.stampUrl,
      // The name that was under the signature WHEN IT WAS SAVED, not today's signatory.
      name: letter.signatoryName,
      title: letter.signatoryTitle,
    },
    employee: { name: letter.employeeName, signatureUrl: null },
  };

  async function download() {
    if (!letter) return;
    setPreparing(true);
    await printLetter(`${label.title} - ${letter.employeeName}`, [
      logoUrl,
      signing.signatureUrl,
      signing.stampUrl,
    ]);
    setPreparing(false);
  }

  async function remove() {
    const target = removing;
    if (!target) return;
    setBusy(true);
    await alert.run(async () => {
      await authedFetch(`${base}/${target.id}`, { method: 'DELETE' });
      if (openId === target.id) setOpenId(null);
      list.reload();
      alert.show({
        tone: 'success',
        title: 'Saved letter removed',
        message: `The ${label.lower} saved for ${target.employeeName} has been deleted.`,
      });
    });
    setBusy(false);
    setRemoving(null);
  }

  return (
    <div className="space-y-6">
      <Card title={`Saved ${label.lower}s`} meta={`${letters.length} saved`}>
        {letters.length === 0 ? (
          <p className="text-body text-ink2">
            No {label.lower} has been saved yet. Make one for an employee, then press{' '}
            <span className="font-medium text-ink">Save {label.lower}</span> — it will be kept
            here exactly as it was, to open and print again.
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {letters.map((item) => {
              const active = item.id === openId;
              return (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0">
                    <p
                      className={`text-body ${active ? 'font-semibold' : 'font-medium'} text-ink`}
                    >
                      {item.employeeName}
                      {item.employeeCode && (
                        <span className="tnum ml-2 font-mono text-label font-normal text-ink3">
                          {item.employeeCode}
                        </span>
                      )}
                    </p>
                    <p className="text-label text-ink3">
                      Saved {formatDateTime(item.savedAt, timezone)}
                      {/* Said on the row, where an owner would look: this is no longer
                          exactly what was saved that day. */}
                      {item.editedAt && ` · Edited ${formatDateTime(item.editedAt, timezone)}`}{' '}
                      ·{' '}
                      {LETTER_DESIGNS.find((design) => design.id === item.design)?.name ??
                        'Design'}{' '}
                      design
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <button
                      type="button"
                      aria-pressed={active && !editing}
                      onClick={() => {
                        setEditing(false);
                        setOpenId(active && !editing ? null : item.id);
                      }}
                      className={`btn btn-sm ${
                        active && !editing ? 'btn-primary' : 'btn-secondary'
                      }`}
                    >
                      {active && !editing ? 'Close' : 'Open'}
                    </button>
                    <button
                      type="button"
                      aria-pressed={active && editing}
                      onClick={() => {
                        setOpenId(item.id);
                        setEditing(true);
                      }}
                      className={`btn btn-sm ${
                        active && editing ? 'btn-primary' : 'btn-secondary'
                      }`}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => setRemoving(item)}
                      className="btn btn-ghost btn-sm"
                    >
                      Delete
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {openId &&
        editing &&
        (letter ? (
          <SavedLetterEditor
            // Keyed on the letter AND on when it was last changed, so the form is built
            // from what is stored now — never from a draft left over from another letter.
            key={`${letter.id}:${letter.editedAt ?? 'saved'}`}
            kind={kind}
            letter={letter}
            logoUrl={logoUrl}
            signing={signing}
            onCancel={() => setEditing(false)}
            onSaved={() => {
              // Both reads are cached: the list carries the "Edited" mark and the opened
              // copy carries the words, and each would otherwise show the old version.
              invalidate(base);
              list.reload();
              opened.reload();
              setEditing(false);
            }}
          />
        ) : (
          <p className="text-body text-ink3">{opened.error ?? 'Loading the letter…'}</p>
        ))}

      {openId && !editing && (
        <Card
          title={letter ? letter.employeeName : 'Opening…'}
          actions={
            <button
              type="button"
              disabled={!letter || preparing}
              onClick={() => void download()}
              className="btn btn-primary btn-sm"
            >
              {preparing ? 'Preparing…' : `Download ${label.lower}`}
            </button>
          }
        >
          {opened.error ? (
            <p className="text-body text-absent">{opened.error}</p>
          ) : document_ ? (
            <>
              <p className="mb-4 text-label text-ink3">
                Saved {formatDateTime(letter?.savedAt ?? null, timezone)}
                {letter?.editedAt
                  ? `, and edited ${formatDateTime(letter.editedAt, timezone)}`
                  : ''}
                . Changing the wording you designed, or the employee&rsquo;s record, does not
                change a saved letter — only Edit does.
              </p>
              <div className="mx-auto max-w-3xl overflow-hidden rounded-card border border-line bg-raised p-3 sm:p-5">
                <ScaledLetter>
                  <LetterDocument {...document_} />
                </ScaledLetter>
              </div>
            </>
          ) : (
            <p className="text-body text-ink3">Loading the letter…</p>
          )}
        </Card>
      )}

      {/* The copy that is printed — laid out off-screen so its pages fit their sheets
          exactly as the preview above does. See LetterPrintHost. */}
      {document_ && !editing && (
        <LetterPrintHost>
          <LetterPrintPage />
          <LetterDocument {...document_} />
        </LetterPrintHost>
      )}

      <ConfirmDialog
        open={removing !== null}
        destructive
        title={`Delete this saved ${label.lower}?`}
        message={
          `The ${label.lower} saved for ${removing?.employeeName ?? 'this employee'} will be ` +
          'removed from this list. A copy you have already downloaded or printed is not ' +
          'affected.\n\nThis cannot be undone — to have it here again you would make and ' +
          'save the letter again.'
        }
        confirmLabel="Delete"
        busy={busy}
        busyLabel="Deleting…"
        onConfirm={() => void remove()}
        onCancel={() => setRemoving(null)}
      />
    </div>
  );
}
