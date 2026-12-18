import { env } from '../../lib/env';
import { addressLines, contact, hasAddress, hasLegalEntity, legalEntity } from '../../lib/brand';
import { BackButton } from '../ui/BackButton';

/**
 * Shared shell for /terms, /privacy and /refund.
 *
 * THE BANNER IS NOT DECORATION. CLAUDE.md §7 requires these pages to be generated as
 * a clearly-marked starting draft with a lawyer's review before the first paying
 * customer, and the reason is specific: under the v1 bring-your-own-database model
 * the customer held their own data, and under this one the operator holds every
 * customer's attendance records, location traces, photographs and salary data. That
 * makes the operator unambiguously the Data Fiduciary under the DPDP Act 2023.
 */

export interface Clause {
  heading: string;
  paragraphs: string[];
}

export function LegalPage({
  title,
  intro,
  clauses,
}: {
  title: string;
  intro: string;
  clauses: Clause[];
}) {
  return (
    <article className="mx-auto max-w-3xl px-6 pb-14 pt-[30px]">
      {/* Falls back to the landing page, which is where these are linked from. */}
      <BackButton href="/" />

      <h1 className="mt-4 text-3xl font-semibold tracking-tight text-brand-ink">{title}</h1>

      <p className="mt-3 text-body text-ink3">
        Effective {env.NEXT_PUBLIC_TERMS_EFFECTIVE_DATE}
      </p>

      <div
        role="note"
        className="mt-6 rounded-card border-l-4 border-warn bg-warn-soft/18 p-4 text-body text-ink2"
      >
        <p className="font-semibold">Draft — not yet reviewed by a lawyer.</p>
        <p className="mt-2 leading-relaxed">
          This is a starting draft written to describe how {env.NEXT_PUBLIC_APP_NAME}{' '}
          actually works. It has not been reviewed by a qualified legal professional and
          must be before the service is offered to a paying customer. Indian law,
          including the Digital Personal Data Protection Act 2023, places specific
          obligations on whoever holds this kind of data.
        </p>
        {!hasLegalEntity && (
          <p className="mt-2 leading-relaxed">
            The registered legal entity has not been configured, so this document names
            the product rather than a company. Set <code>NEXT_PUBLIC_LEGAL_ENTITY</code>{' '}
            before publishing.
          </p>
        )}
      </div>

      <p className="mt-8 leading-relaxed text-ink2">{intro}</p>

      <div className="mt-10 space-y-9">
        {clauses.map((clause, index) => (
          <section key={clause.heading}>
            <h2 className="text-lg font-semibold text-brand-ink">
              {index + 1}. {clause.heading}
            </h2>
            {clause.paragraphs.map((paragraph) => (
              <p key={paragraph.slice(0, 40)} className="mt-3 leading-relaxed text-ink2">
                {paragraph}
              </p>
            ))}
          </section>
        ))}

        {/* §7f — the address again, in the contact clause. */}
        <section>
          <h2 className="text-lg font-semibold text-brand-ink">{clauses.length + 1}. Contact</h2>
          <p className="mt-3 leading-relaxed text-ink2">
            Questions about this document, or any request concerning your personal data,
            should go to {legalEntity} at{' '}
            <a
              className="underline underline-offset-2 hover:text-brand-ink"
              href={`mailto:${contact.email}`}
            >
              {contact.email}
            </a>
            .
          </p>
          {hasAddress && (
            <address className="mt-3 space-y-1 not-italic leading-relaxed text-ink2">
              {addressLines.map((line) => (
                <div key={line}>{line}</div>
              ))}
            </address>
          )}
        </section>
      </div>
    </article>
  );
}
