'use client';

import { useMemo, useState } from 'react';
import { authedFetch, invalidate, useApi } from '../../lib/useApi';
import {
  LETTER_LABEL,
  fillPages,
  previewValue,
  previewValues,
  type LetterKind,
  type LetterPayload,
  type LetterProfile,
  type LetterSigning,
} from '../../lib/letters';
import { Card } from '../ui/primitives';
import { useAlert } from '../ui/AlertDialog';
import { EnterGroup, EnterItem } from '../motion/Enter';
import { LetterDesigner } from './LetterDesigner';
import { LetterDesignGallery } from './LetterDesignGallery';
import { LetterDocument, LETTER_DESIGNS } from './LetterDocument';
import { LetterMaker } from './LetterMaker';
import { SavedLetters } from './SavedLetters';
import { ScaledLetter } from './ScaledLetter';
import { ListSkeleton } from '../ui/primitives';

/**
 * The offer letter screen, and the leaving letter screen — one component, told which.
 *
 * THE TWO ARE THE SAME SCREEN WITH DIFFERENT WORDS, and are built as one so they cannot
 * drift: write the letter once, pick one of ten designs, then make it for an employee.
 * What differs is the starting wording and the label on every button, and both come from
 * `kind`.
 *
 * FOUR BUTTONS, AND WHICH ARE OFFERED DEPENDS ON ONE FACT — whether the letter has been
 * designed yet.
 *
 *   Not yet   "Design offer letter", and nothing else. There is no design to show and no
 *             letter to make, and buttons that lead to an explanation of why they do
 *             nothing are worse than their absence.
 *   Designed  "Design offer letter" to change the wording, "Show offer letter design" to
 *             see and change the look, "Make offer letter" to produce one for an
 *             employee, and "Saved offer letter" for the ones that were kept — each as
 *             it was on the day it was saved, to open and print again.
 *
 * THE VIEW IS STATE, NOT A ROUTE. The rail highlights a destination by exact path, so a
 * sub-route per button would leave nothing selected in the navigation while the owner was
 * plainly still on this screen.
 */

type View = 'design' | 'designs' | 'make' | 'saved';

/** What this screen reads from /owner/profile — the letter's share of it, plus the zone. */
type Profile = LetterProfile & { company: { timezone: string } };

const letterPath = (kind: LetterKind) => `/owner/letters/${kind}`;

export function LetterWorkspace({ kind }: { kind: LetterKind }) {
  const label = LETTER_LABEL[kind];
  const alert = useAlert();

  // The company's own details come from the profile route that already serves them —
  // which is also what "fetched from your profile" on the design screen literally means.
  const profile = useApi<Profile>('/owner/profile');
  const letter = useApi<LetterPayload>(letterPath(kind));

  const [view, setView] = useState<View | null>(null);
  /**
   * The signature and stamp as last stored FROM THIS SCREEN.
   *
   * Held here rather than refetched, because the design form above it is a draft: a
   * reload of the whole payload while somebody is halfway through rewording page two
   * must not be able to put the saved wording back over what they typed.
   */
  const [stored, setStored] = useState<LetterSigning | null>(null);
  /** The design being looked at in the gallery, before it is chosen. */
  const [looking, setLooking] = useState<number | null>(null);
  const [choosing, setChoosing] = useState(false);

  const template = letter.data?.template ?? null;
  const signing = stored ?? letter.data?.signing ?? null;

  /** The saved letter with sample values in its blanks — what the gallery draws. */
  const sample = useMemo(() => {
    if (!template || !signing || !profile.data) return null;
    const signatoryName = signing.signatoryName ?? profile.data.owner.name;
    return {
      letterhead: template.letterhead,
      logoUrl: profile.data.company.logoUrl,
      pages: fillPages(
        template.pages,
        previewValues(profile.data, {
          companyName: template.letterhead.companyName,
          signatoryName,
        }),
        previewValue,
      ),
      owner: {
        signatureUrl: signing.signatureUrl,
        stampUrl: signing.stampUrl,
        name: signatoryName,
        title: signing.signatoryTitle ?? '',
      },
      // The owner's own name under the employee's line — see `previewValues`.
      employee: { name: profile.data.owner.name, signatureUrl: null },
    };
  }, [template, signing, profile.data]);

  if ((profile.loading && !profile.data) || (letter.loading && !letter.data)) {
    return <ListSkeleton rows={4} label="Loading…" />;
  }
  if (profile.error) return <p className="text-body text-absent">{profile.error}</p>;
  if (letter.error) return <p className="text-body text-absent">{letter.error}</p>;
  if (!profile.data || !letter.data || !signing) return null;

  const designed = template !== null;
  // Once designed, the screen opens on the design — the thing most often come back to
  // look at. Before that there is only one thing to do, and it is offered below.
  const active: View | null = view ?? (designed ? 'designs' : null);

  function signingChanged(next: LetterSigning) {
    setStored(next);
    // Both kinds read the one signing row, so the OTHER letter's cached payload is now
    // stale too — and it is the one this screen has no handle on.
    invalidate(letterPath('offer'));
    invalidate(letterPath('leaving'));
  }

  async function chooseDesign(design: number) {
    setChoosing(true);
    await alert.run(async () => {
      await authedFetch(`${letterPath(kind)}/design`, { method: 'PUT', body: { design } });
      invalidate(letterPath(kind));
      letter.reload();
      setLooking(null);
      alert.show({
        tone: 'success',
        title: 'Design chosen',
        message: `Every ${label.lower} you make from now on uses the ${
          LETTER_DESIGNS.find((d) => d.id === design)?.name ?? ''
        } design.`,
      });
    });
    setChoosing(false);
  }

  const tab = (target: View, text: string) => (
    <button
      type="button"
      aria-pressed={active === target}
      onClick={() => setView(target)}
      className={`btn ${active === target ? 'btn-primary' : 'btn-secondary'}`}
    >
      {text}
    </button>
  );

  const shownDesign = looking ?? template?.design ?? 1;

  return (
    /*
     * `print:hidden` on the whole screen, with the printable letter portalled to the body
     * from inside the maker. Without it "Download" would print the form as well.
     */
    <EnterGroup className="space-y-6 print:hidden">
      <EnterItem>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">
          {label.title}
        </h1>
        <p className="mt-1 text-body text-ink3">
          {kind === 'offer'
            ? 'Write it once, choose a design, and make one for any employee.'
            : 'A relieving letter for somebody who is leaving — written once, made for anyone.'}
        </p>
      </EnterItem>

      <EnterItem className="flex flex-wrap gap-2">
        {tab('design', `Design ${label.lower}`)}
        {designed && tab('designs', `Show ${label.lower} design`)}
        {designed && tab('make', `Make ${label.lower}`)}
        {designed && tab('saved', `Saved ${label.lower}`)}
      </EnterItem>

      {/*
       * PLAIN BLOCKS FROM HERE DOWN, not EnterItems. An EnterItem takes its state from
       * the group, and these mount long after the group has finished entering — when a
       * button is pressed. Staggering them in again on every change of view would make
       * the screen feel like it reloads each time.
       */}
      {active === null && (
        <div>
          <Card title="Not designed yet">
            <p className="text-body text-ink2">
              You have not designed your {label.lower} yet. It takes a few minutes: your
              company details are filled in from your profile, a ready-made letter is there to
              start from, and you choose one of ten designs.
            </p>
            <button
              type="button"
              onClick={() => setView('design')}
              className="btn btn-primary mt-4"
            >
              Design {label.lower}
            </button>
          </Card>
        </div>
      )}

      {active === 'design' && (
        <div>
          <LetterDesigner
            /*
             * KEYED ON WHEN IT WAS LAST SAVED, so a save remounts the form on what the
             * server now holds — trimmed, and with empty rows gone — rather than leaving
             * a draft on screen that differs from the letter by a trailing space.
             */
            key={template?.updatedAt ?? 'new'}
            kind={kind}
            profile={profile.data}
            payload={{ template, signing }}
            onSigningChanged={signingChanged}
            onSaved={() => {
              invalidate(letterPath(kind));
              letter.reload();
              setLooking(null);
              // Straight to the ten designs, with the letter that was just saved in them.
              setView('designs');
              alert.show({
                tone: 'success',
                title: `${label.title} saved`,
                message: 'Here are the ten designs with your letter in them. Choose any one.',
              });
            }}
          />
        </div>
      )}

      {active === 'designs' && template && sample && (
        <>
          <div>
            <Card
              title="Ten designs"
              meta={`Using ${String(template.design).padStart(2, '0')}`}
            >
              <p className="mb-4 text-body text-ink3">
                Your {label.lower} in each of the ten designs. Tap one to look at it, then
                choose it. The wording is yours to change under Design {label.lower}; the
                designs themselves are fixed.
              </p>
              <LetterDesignGallery
                letter={sample}
                selected={shownDesign}
                onSelect={setLooking}
                disabled={choosing}
              />
            </Card>
          </div>

          <div>
            <Card
              title={LETTER_DESIGNS.find((d) => d.id === shownDesign)?.name ?? 'Design'}
              actions={
                shownDesign === template.design ? (
                  <span className="text-label font-medium text-brand-ink">✓ In use</span>
                ) : (
                  <button
                    type="button"
                    disabled={choosing}
                    onClick={() => void chooseDesign(shownDesign)}
                    className="btn btn-primary btn-sm"
                  >
                    {choosing ? 'Saving…' : 'Use this design'}
                  </button>
                )
              }
            >
              <p className="mb-4 text-label text-ink3">
                Shown with your own name and sample details. The real ones are filled in when
                you make a letter for an employee.
              </p>
              <div className="mx-auto max-w-3xl overflow-hidden rounded-card border border-line bg-raised p-3 sm:p-5">
                <ScaledLetter>
                  <LetterDocument {...sample} design={shownDesign} />
                </ScaledLetter>
              </div>
            </Card>
          </div>
        </>
      )}

      {active === 'saved' && (
        <div>
          <SavedLetters
            kind={kind}
            logoUrl={profile.data.company.logoUrl}
            signing={signing}
            timezone={profile.data.company.timezone}
          />
        </div>
      )}

      {active === 'make' && template && (
        <div>
          <LetterMaker
            kind={kind}
            profile={profile.data}
            template={template}
            signing={signing}
            timezone={profile.data.company.timezone}
          />
        </div>
      )}
    </EnterGroup>
  );
}
