'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/**
 * The role switch in the auth bar — "OWNER SIGN-IN / STAFF SIGN-IN", mono and tracked
 * like the rest of the sheet annotations. It answers "which side of the product am I
 * signing into?" at a glance and offers the other side without going back through
 * /choose-role.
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
  { href: '/owner/login', label: 'Owner sign-in', prefix: '/owner' },
  { href: '/employee/login', label: 'Staff sign-in', prefix: '/employee' },
] as const;

export function AuthNav() {
  const pathname = usePathname();

  return (
    <nav aria-label="Role" className="flex items-center gap-1">
      {LINKS.map(({ href, label, prefix }) => {
        const active = pathname.startsWith(prefix);
        return (
          <Link
            key={label}
            href={href}
            aria-current={active ? 'page' : undefined}
            // Tighter tracking and padding below `sm`: the two labels together are
            // roughly twice the width they were, and on a 360px phone they share the
            // bar with the wordmark. The letterspacing is the first thing to give.
            className={`whitespace-nowrap px-2 py-1.5 font-mono text-label uppercase tracking-[0.06em] transition duration-micro focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:px-3 sm:tracking-[0.14em] ${
              active
                ? 'bg-white/10 text-white'
                : 'text-white/60 hover:text-white'
            }`}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
