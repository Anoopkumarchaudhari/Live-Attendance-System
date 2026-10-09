'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/**
 * The role switch in the auth bar — three ways in, each a button in a colour of its own.
 * It answers "which side of the product am I signing into?" at a glance and offers the
 * other sides without going back through /choose-role.
 *
 * BUTTONS, AND THREE DIFFERENT ONES. These were mono text links wearing the same
 * red-green-blue gradient as every other link in the product, so three destinations that
 * could not be more different read as one run of underlined text. They are `.btn` pills
 * now — the travelling rim on hover comes with the class — and the fill is what tells
 * them apart before the label is read:
 *
 *   Owner sign-in     blue    the brand's own fill; this is the person the product is for
 *   Staff sign-in     green   the colour "present" wears on every screen a member of
 *                             staff will ever look at
 *   Designate Owner   amber   neither of the above: an account that looks and does not
 *                             touch, in the colour the console uses for "take care"
 *
 * None of them is red. Red is destroy and sign-out everywhere else, and a way IN must
 * not borrow it.
 *
 * THE WORD "SIGN-IN" IS IN THE LABEL because "OWNER" and "STAFF" alone did not say what
 * pressing them would do. Two nouns side by side in a header read as a category filter
 * — the thing you are looking at — rather than as two doors, and somebody halfway
 * through a signup had no way to tell that the other one led to a login form.
 *
 * A client component only because the active state comes from the pathname; the
 * landing page keeps its own header and never renders this.
 */
const LINKS = [
  {
    href: '/owner/login',
    label: 'Owner sign-in',
    prefix: '/owner',
    tone: 'btn-primary',
    wideOnly: false,
  },
  {
    href: '/employee/login',
    label: 'Staff sign-in',
    prefix: '/employee',
    tone: 'btn-success',
    wideOnly: false,
  },
  /*
   * THE THIRD DOOR — the staff console sign-in, for an account the owner created so
   * somebody else can look at the company's records. It had no link anywhere; the only
   * way in was to be told the URL.
   *
   * NOT ON A PHONE, and that is arithmetic rather than a preference: the two labels
   * above already share a 360px bar with the wordmark (see the note on the link below),
   * and a third does not fit beside them at any letterspacing. Below `sm` the same
   * destination is the "Designate Owner" row on /choose-role, one Back press away.
   */
  {
    href: '/delegate/login',
    label: 'Designate Owner',
    prefix: '/delegate',
    tone: 'btn-warn',
    wideOnly: true,
  },
] as const;

export function AuthNav() {
  const pathname = usePathname();

  return (
    <nav aria-label="Role" className="flex items-center gap-1.5 sm:gap-2">
      {LINKS.map(({ href, label, prefix, tone, wideOnly }) => {
        const active = pathname.startsWith(prefix);
        return (
          <Link
            key={label}
            href={href}
            aria-current={active ? 'page' : undefined}
            /*
             * `btn-sm`, and tighter still below `sm`: two pills share a 360px bar with
             * the wordmark, and the padding is the first thing to give — the label is
             * the part that has to stay readable.
             *
             * "YOU ARE HERE" IS A WHITE OUTLINE, set off from the pill. The fill is
             * already spoken for — it is what tells the three apart — so the form that is
             * on screen is marked around its button rather than by recolouring it. The
             * other two stay at full strength: a dimmed button reads as a disabled one,
             * and these are the way to the other sign-in forms.
             */
            className={`btn btn-sm ${tone} whitespace-nowrap px-2.5 sm:px-3.5 ${
              wideOnly ? 'hidden sm:inline-flex' : ''
            } ${active ? 'outline outline-2 outline-offset-2 outline-white/80' : ''}`}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
