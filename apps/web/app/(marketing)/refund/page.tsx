import type { Metadata } from 'next';
import { LegalPage, type Clause } from '../../../components/marketing/LegalPage';
import { env } from '../../../lib/env';

export const metadata: Metadata = {
  title: `Refund Policy — ${env.NEXT_PUBLIC_APP_NAME}`,
  description: `When ${env.NEXT_PUBLIC_APP_NAME} refunds a payment.`,
};

/**
 * The footer links a Refund policy (§7e), so the page has to exist — a footer link to
 * a 404 is worse than no link.
 *
 * Deliberately thin: there is no billing system yet, and inventing refund windows and
 * proration rules for a product that cannot take a payment would be writing fiction
 * into a legal document. It says what is true today and names what must be filled in.
 */
const CLAUSES: Clause[] = [
  {
    heading: 'Current status',
    paragraphs: [
      `${env.NEXT_PUBLIC_APP_NAME} does not currently process payments, so no refund can arise. This page exists so the commitment is written down before billing is introduced, not after.`,
    ],
  },
  {
    heading: 'What we intend',
    paragraphs: [
      'When paid plans are introduced, a subscription will be cancellable at any time and will continue to the end of the period already paid for. We do not intend to charge for a period you cancel before it begins.',
      'Where the Service is unavailable for a sustained period through our fault, we intend to credit the affected time rather than require you to ask for it.',
      'Your data is exportable at any time, whether or not you are paying, so cancelling never means losing your records.',
    ],
  },
  {
    heading: 'Before billing goes live',
    paragraphs: [
      'The specific refund window, the proration rules, the payment methods accepted and the applicable tax treatment must be settled and stated here — reviewed alongside the Terms of Service — before the first payment is taken.',
    ],
  },
];

export default function RefundPage() {
  return (
    <LegalPage
      title="Refund Policy"
      intro="What happens to money you have paid us, and what will happen once there is any."
      clauses={CLAUSES}
    />
  );
}
