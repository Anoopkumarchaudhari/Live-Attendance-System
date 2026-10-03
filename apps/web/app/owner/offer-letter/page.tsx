import { LetterWorkspace } from '../../../components/letters/LetterWorkspace';

/**
 * Offer letters — written once, drawn in one of ten designs, made for any employee.
 *
 * The whole screen is `LetterWorkspace`, shared with the leaving letter: the two differ in
 * their wording and in nothing else, so they are one component told which it is.
 */
export default function OfferLetterPage() {
  return <LetterWorkspace kind="offer" />;
}
