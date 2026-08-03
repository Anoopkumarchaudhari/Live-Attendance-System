'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/**
 * The role switch in the auth bar — "OWNER / STAFF", mono and tracked like the rest
 * of the sheet annotations. It answers "which side of the product am I signing into?"
 * at a glance and offers the other side without going back through /choose-role.
 *
 * A client component only because the active state comes from the pathname; the
 * landing page keeps its own header and never renders this.
 */
const LINKS = [
  { href: '/owner/login', label: 'Owner', prefix: '/owner' },
  { href: '/employee/login', label: 'Staff', prefix: '/employee' },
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
            className={`px-3 py-1.5 font-mono text-label uppercase tracking-[0.14em] transition duration-micro focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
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
