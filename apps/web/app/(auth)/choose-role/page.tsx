import Link from 'next/link';
import type { Metadata } from 'next';
import { env } from '../../../lib/env';
import { BackButton } from '../../../components/ui/BackButton';

export const metadata: Metadata = {
  title: `Create an account — ${env.NEXT_PUBLIC_APP_NAME}`,
};

/**
 * The fork at the top of the funnel.
 *
 * Asked first because the two paths diverge immediately and irreversibly: an owner
 * creates a company, an employee joins one with a code they must already have. Asking
 * later would mean discarding a half-filled form.
 *
 * Each card is indexed like a sheet in a drawing set — "01 — OWNER", "02 — STAFF".
 */
const ROLES = [
  {
    index: '01 — Owner',
    href: '/owner/signup',
    signIn: '/owner/login',
    title: 'I run the business',
    body: 'Create the company, set the rules, approve your staff and see everyone’s attendance.',
    note: 'You will get a company code to share with your team.',
  },
  {
    index: '02 — Staff',
    href: '/employee/signup',
    signIn: '/employee/login',
    title: 'I work here',
    body: 'Join a company that already exists, punch in and out, and see your own record.',
    note: 'You will need your employer’s company code.',
  },
] as const;

export default function ChooseRolePage() {
  return (
    <div className="w-full px-4 pb-5 pt-[30px] sm:px-6 sm:pb-6">
      {/* At the page's left edge, outside the centred column, like every auth screen. */}
      <BackButton href="/" />
      <div className="mx-auto mt-2 w-full max-w-3xl">
      <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink sm:text-4xl">
        Which describes you?
      </h1>
      <p className="mt-2 text-body text-ink3">
        This decides how your account is set up, so it is asked first.
      </p>

      <div className="mt-8 grid gap-6 sm:grid-cols-2">
        {ROLES.map((role) => (
          <div key={role.title} className="flex h-full flex-col rounded-card border border-line bg-raised p-6">
              {/* THE INDEX IS THE LABEL, so it is sized and lit like one. At 12px in
                  `ink3` it was the faintest thing on a card whose whole job is to be
                  chosen between — a sheet number in the corner of a drawing. It is the
                  same annotation, three points larger, in brand ink on a brand wash, so
                  "01 — OWNER" and "02 — STAFF" are what the eye lands on first. */}
              <p className="inline-flex items-center rounded-ctl bg-brand-wash px-2.5 py-1 font-mono text-h2 uppercase tracking-[0.14em] text-brand-ink">
                {role.index}
              </p>
              <h2 className="mt-2 font-display text-xl font-bold uppercase tracking-wide text-brand-ink">
                {role.title}
              </h2>
              <p className="mt-2 text-body leading-relaxed text-ink2">{role.body}</p>
              <p className="mt-3 flex-1 border-t border-line pt-3 text-label text-ink3">
                {role.note}
              </p>

              <Link
                href={role.href}
                className="btn btn-primary mt-5"
              >
                Create an account
              </Link>
              <Link
                href={role.signIn}
                className="btn btn-secondary mt-2"
              >
                I already have an account
              </Link>
          </div>
        ))}
      </div>

      {/*
        THE THIRD WAY IN, and until this it had no door. The staff console sign-in
        (/delegate/login) is for an account the owner created so somebody else can look
        at the company's records, and the only way to reach it was to be told the URL —
        the Permissions screen literally prints it for the owner to pass on.

        A ROW, NOT A THIRD CARD. The two cards above are a choice between kinds of
        ACCOUNT TO CREATE, and this is neither: nobody signs up as one of these, the
        owner makes them. So it sits under the fork as the sign-in it is, with no
        "Create an account" beside it to mislead.
      */}
      <div className="mt-6 flex flex-col gap-4 rounded-card border border-line bg-raised p-6 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-xl font-bold uppercase tracking-wide text-brand-ink">
            The owner set up an account for me
          </h2>
          <p className="mt-1 text-body leading-relaxed text-ink2">
            Sign in with your email and the password your employer gave you, to use
            the screens they shared with you.
          </p>
        </div>
        <Link href="/delegate/login" className="btn btn-secondary shrink-0">
          Designate Owner
        </Link>
      </div>
      </div>
    </div>
  );
}
