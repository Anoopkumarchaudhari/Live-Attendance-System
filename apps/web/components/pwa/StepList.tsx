import type { InstallSteps } from '../../lib/pwa';

/**
 * A platform's install steps, rendered.
 *
 * Shared by the /install page and by the sheet the install button opens when the browser
 * cannot be prompted — the two places somebody reads these. One component because the two
 * must not drift: a person who taps Install, reads the sheet, then opens /install because
 * they lost their place should find the same words, not a second variant of them.
 */
export function StepList({ steps }: { steps: InstallSteps }) {
  return (
    <>
      {/*
       * The blocker LEADS, above the steps, when there is one. Somebody in Chrome on an
       * iPhone needs to know the app cannot be installed from where they are BEFORE they
       * go hunting through a share sheet for a row that is not in it.
       */}
      {steps.blocker && (
        <p className="rounded-ctl border-l-[3px] border-absent-soft bg-absent-soft/10 px-4 py-3 text-body text-ink2">
          {steps.blocker}
        </p>
      )}

      <ol className={steps.blocker ? 'mt-4 space-y-3' : 'space-y-3'}>
        {steps.steps.map((step, index) => (
          <li key={step} className="flex gap-3 text-body text-ink2">
            <span
              aria-hidden="true"
              className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-pill bg-brand-wash text-label font-semibold text-brand-ink"
            >
              {index + 1}
            </span>
            <span className="min-w-0">{step}</span>
          </li>
        ))}
      </ol>
    </>
  );
}
