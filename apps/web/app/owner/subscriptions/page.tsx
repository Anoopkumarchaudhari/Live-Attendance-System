'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  addCycle,
  cycleMonths,
  isRecurringCycle,
  SUBSCRIPTION_DUE_SOON_DAYS,
  SUBSCRIPTION_INTERVAL_MAX,
  SUBSCRIPTION_LIMITS,
  suggestedRenewalExpiry,
  type Subscription,
  type SubscriptionCycle,
  type SubscriptionRenewal,
} from '@liveattendance/shared';
import { Drawer } from '../../../components/ui/Drawer';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog';
import { Button, ListSkeleton, ErrorNote } from '../../../components/ui/primitives';
import { Field, Select, Textarea, CONTROL_BARE } from '../../../components/ui/Form';
import { Segmented } from '../../../components/ui/Segmented';
import { useAlert } from '../../../components/ui/AlertDialog';
import { authedFetch, invalidate, useApi } from '../../../lib/useApi';
import { formatDate } from '../../../lib/dates';

/**
 * Subscriptions — what the company pays for, how to sign in to each, and when each runs
 * out.
 *
 * ORDERED BY WHAT NEEDS DOING. The server returns the soonest expiry first, so the top of
 * the list is always the next thing to renew, and anything already lapsed sits above it in
 * red. Nothing has to be sorted or searched to answer "what is about to stop working?".
 *
 * THE PASSWORD IS NEVER IN THE LIST. Each card knows only whether one is saved; Show and
 * Copy fetch it for that one card, the fetch is recorded in the change history, and what
 * was shown is forgotten again after half a minute.
 */

interface Payload {
  today: string;
  subscriptions: Subscription[];
}

type Standing = 'expired' | 'due' | 'active' | 'open';
type Filter = 'all' | 'due' | 'expired';

/** The four ways to pay, in the order the form offers them. */
const BILLING_OPTIONS: readonly { value: SubscriptionCycle; label: string }[] = [
  { value: 'monthly', label: 'Monthly' },
  { value: 'yearly', label: 'Yearly' },
  { value: 'one_time', label: 'One-time purchase' },
  { value: 'pay_per_use', label: 'Pay-per-use' },
];

/** "Monthly", "Every 3 months", "Every 2 years", "Pay-per-use". */
function cycleLabel(cycle: SubscriptionCycle, interval: number): string {
  if (cycle === 'monthly') return interval === 1 ? 'Monthly' : `Every ${interval} months`;
  if (cycle === 'yearly') return interval === 1 ? 'Yearly' : `Every ${interval} years`;
  return cycle === 'one_time' ? 'One-time purchase' : 'Pay-per-use';
}

/**
 * What follows the price — "₹1,499 / month", "₹2,400 / 3 years". Nothing for the two
 * cycles with no term; the card names those in words instead.
 */
function perPeriod(cycle: SubscriptionCycle, interval: number): string {
  if (cycle === 'monthly') return interval === 1 ? ' / month' : ` / ${interval} months`;
  if (cycle === 'yearly') return interval === 1 ? ' / year' : ` / ${interval} years`;
  return '';
}

/** The short list the form offers. Any three-letter code is accepted by the server. */
const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD', 'CAD'];

const STANDING_CHIP: Record<Standing, string> = {
  expired: 'bg-leave-soft/18 text-leave',
  due: 'bg-half-soft/18 text-half',
  active: 'bg-present-soft/18 text-present',
  open: 'bg-weekoff/18 text-ink2',
};

/** How long a revealed password stays on screen before it is hidden again. */
const REVEAL_MS = 30_000;

function standingOf(sub: Subscription): Standing {
  if (sub.daysLeft === null) return 'open';
  if (sub.daysLeft < 0) return 'expired';
  if (sub.daysLeft <= SUBSCRIPTION_DUE_SOON_DAYS) return 'due';
  return 'active';
}

/** The chip's words. The colour repeats them; it never carries them alone. */
function standingText(sub: Subscription): string {
  const days = sub.daysLeft;
  if (days === null) {
    if (sub.billingCycle === 'one_time') return 'Owned outright';
    if (sub.billingCycle === 'pay_per_use') return 'Pay as you go';
    return 'No expiry date';
  }
  if (days < -1) return `Expired ${-days} days ago`;
  if (days === -1) return 'Expired yesterday';
  if (days === 0) return 'Expires today';
  if (days === 1) return 'Expires tomorrow';
  if (days <= SUBSCRIPTION_DUE_SOON_DAYS) return `Expires in ${days} days`;
  return `Active · ${days} days left`;
}

const MONEY_BY_CURRENCY = new Map<string, Intl.NumberFormat>();

/**
 * "₹1,499.50", "$240.00" — Indian grouping, the currency's own symbol.
 *
 * A code Intl has no symbol for still formats (it prints the code); one it refuses
 * outright falls back to "XYZ 12.00" rather than taking the whole list down with it.
 */
function formatPrice(amount: string | null, currency: string): string {
  if (amount === null) return '—';
  let formatter = MONEY_BY_CURRENCY.get(currency);
  if (!formatter) {
    try {
      formatter = new Intl.NumberFormat('en-IN', { style: 'currency', currency });
    } catch {
      return `${currency} ${Number(amount).toFixed(2)}`;
    }
    MONEY_BY_CURRENCY.set(currency, formatter);
  }
  return formatter.format(Number(amount));
}

/**
 * What the recurring subscriptions still in force cost over a year, per currency.
 *
 * Lapsed ones are left out — a domain nobody renewed is not being paid for — and so is
 * anything with no term: a one-time purchase is not a yearly cost, and a pay-per-use bill
 * is whatever was used, which a typical figure typed into a form would only pretend to
 * know. Kept per currency rather than converted: an exchange rate typed into a form would
 * be wrong by next month.
 */
function yearlyCost(subscriptions: Subscription[]): string {
  const totals = new Map<string, number>();
  for (const sub of subscriptions) {
    const months = cycleMonths(sub.billingCycle, sub.billingInterval);
    if (months === null || sub.price === null || standingOf(sub) === 'expired') continue;
    totals.set(
      sub.currency,
      (totals.get(sub.currency) ?? 0) + (Number(sub.price) * 12) / months,
    );
  }
  if (totals.size === 0) return '—';
  return [...totals]
    .map(([currency, total]) => formatPrice(total.toFixed(2), currency))
    .join(' + ');
}

export default function SubscriptionsPage() {
  const { data, error, loading, reload } = useApi<Payload>('/owner/subscriptions');

  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  /** The subscription being edited; 'new' for the add form; null when neither is open. */
  const [editing, setEditing] = useState<Subscription | 'new' | null>(null);
  const [renewing, setRenewing] = useState<Subscription | null>(null);

  const subscriptions = useMemo(() => data?.subscriptions ?? [], [data]);

  const counts = useMemo(() => {
    let due = 0;
    let expired = 0;
    for (const sub of subscriptions) {
      const standing = standingOf(sub);
      if (standing === 'due') due += 1;
      if (standing === 'expired') expired += 1;
    }
    return { due, expired };
  }, [subscriptions]);

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return subscriptions.filter((sub) => {
      if (filter !== 'all' && standingOf(sub) !== filter) return false;
      if (!needle) return true;
      return [sub.name, sub.provider, sub.username, sub.notes].some((text) =>
        (text ?? '').toLowerCase().includes(needle),
      );
    });
  }, [subscriptions, filter, search]);

  const saved = useCallback(() => {
    setEditing(null);
    setRenewing(null);
    reload();
  }, [reload]);

  if (loading && !data) {
    return <ListSkeleton rows={4} label="Loading…" />;
  }
  // Only the first load has nothing to fall back on; a refetch that fails keeps what is
  // on screen and is reported above it.
  if (error && !data) return <ErrorNote message={error} onRetry={reload} retrying={loading} />;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-body text-ink3">
          What the company pays for, when each renews, and the sign-in for it.
        </p>
        <Button onClick={() => setEditing('new')}>Add subscription</Button>
      </header>

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Subscriptions" value={String(subscriptions.length)} />
        <Tile
          label={`Due in ${SUBSCRIPTION_DUE_SOON_DAYS} days`}
          value={String(counts.due)}
          tone={counts.due > 0 ? 'warn' : undefined}
        />
        <Tile
          label="Expired"
          value={String(counts.expired)}
          tone={counts.expired > 0 ? 'danger' : undefined}
        />
        <Tile
          label="Yearly cost"
          value={yearlyCost(subscriptions)}
          small
          note={
            subscriptions.some((sub) => sub.billingCycle === 'pay_per_use')
              ? 'Pay-per-use not included'
              : undefined
          }
        />
      </dl>

      <div className="flex flex-wrap items-center gap-3">
        <Segmented<Filter>
          label="Show"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: `All (${subscriptions.length})` },
            { value: 'due', label: `Due soon (${counts.due})` },
            { value: 'expired', label: `Expired (${counts.expired})` },
          ]}
        />
        <label className="min-w-[12rem] flex-1 sm:max-w-xs">
          <span className="sr-only">Search subscriptions</span>
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search by name, provider, username…"
            className={CONTROL_BARE}
          />
        </label>
      </div>

      {subscriptions.length === 0 ? (
        <p className="rounded-card border border-line bg-surface px-4 py-6 text-body text-ink3">
          Nothing added yet. Start with the ones that would hurt most if they lapsed — the
          domain your email runs on, your accounting software, the website hosting.
        </p>
      ) : shown.length === 0 ? (
        <p className="rounded-card border border-line bg-surface px-4 py-6 text-body text-ink3">
          No subscriptions match. Clear the search or choose All.
        </p>
      ) : (
        <ul className="space-y-3">
          {shown.map((sub) => (
            <SubscriptionCard
              // Keyed on the last change as well, so a revealed password from before an
              // edit is not still on screen after it.
              key={`${sub.id}:${sub.updatedAt ?? ''}`}
              sub={sub}
              onEdit={() => setEditing(sub)}
              onRenew={() => setRenewing(sub)}
            />
          ))}
        </ul>
      )}

      {/*
        Keyed so each opening starts from that subscription's values, and prefixed per
        drawer: the two are siblings, and both closed would otherwise share one key.
      */}
      <SubscriptionDrawer
        key={`edit:${editing === null ? 'none' : editing === 'new' ? 'new' : editing.id}`}
        open={editing !== null}
        existing={editing === 'new' ? null : editing}
        onClose={() => setEditing(null)}
        onSaved={saved}
      />

      {data && (
        <RenewDrawer
          key={`renew:${renewing?.id ?? 'none'}`}
          sub={renewing}
          today={data.today}
          onClose={() => setRenewing(null)}
          onSaved={saved}
        />
      )}
    </div>
  );
}

/**
 * The inks a tile may colour its figure in — a closed list, like CARD_TONES. "Pick a
 * class per tile" is how a page ends up with a fourth red.
 */
const TILE_INK = {
  neutral: 'text-ink',
  warn: 'text-half',
  danger: 'text-leave',
} as const;

/**
 * The same skin as `KpiTile` — the console's named type scale rather than Tailwind's
 * defaults, so these four match the tiles on Live, Requests and the dashboard.
 */
function Tile({
  label,
  value,
  tone = 'neutral',
  note,
  small = false,
}: {
  label: string;
  value: string;
  tone?: keyof typeof TILE_INK | undefined;
  /** A line of small print under the figure — what it leaves out. */
  note?: string | undefined;
  small?: boolean;
}) {
  return (
    <div className="min-h-[96px] rounded-card border border-line/60 bg-surface p-4 shadow-card lg:shadow-none">
      <dt className="font-mono text-label uppercase tracking-[0.08em] text-ink3">{label}</dt>
      <dd className={`tnum mt-2 ${small ? 'text-h1 font-semibold' : 'text-kpi'} ${TILE_INK[tone]}`}>
        {value}
      </dd>
      {note && <dd className="mt-1 text-label text-ink3">{note}</dd>}
    </div>
  );
}

function SubscriptionCard({
  sub,
  onEdit,
  onRenew,
}: {
  sub: Subscription;
  onEdit: () => void;
  onRenew: () => void;
}) {
  const standing = standingOf(sub);

  return (
    <li
      className={`rounded-card border bg-surface p-4 ${
        standing === 'expired' ? 'border-leave/50' : 'border-line'
      }`}
    >
      {/*
        Stacked on a phone, side by side from sm up. In one wrapping row the details
        shrank to a sliver beside the buttons instead of wrapping above them.
      */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 sm:flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-display text-body font-bold uppercase tracking-wide text-brand-ink">
              {sub.name}
            </h2>
            <span
              className={`rounded-pill border border-line px-2 py-0.5 text-label font-medium ${STANDING_CHIP[standing]}`}
            >
              {standingText(sub)}
            </span>
            {sub.autoRenew && (
              <span className="rounded-pill border border-line px-2 py-0.5 text-label text-ink3">
                Auto-renews
              </span>
            )}
          </div>

          <p className="tnum mt-1 text-body text-ink2">
            {[
              sub.provider,
              sub.price !== null
                ? `${formatPrice(sub.price, sub.currency)}${perPeriod(sub.billingCycle, sub.billingInterval)}`
                : null,
              // Said in words when the price cannot say it: no price, or no term.
              sub.price === null || !isRecurringCycle(sub.billingCycle)
                ? cycleLabel(sub.billingCycle, sub.billingInterval)
                : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>

          <p className="tnum mt-1 text-label text-ink3">
            {sub.expiryDate
              ? `${standing === 'expired' ? 'Expired' : 'Expires'} ${formatDate(sub.expiryDate)}`
              : 'No expiry date'}
            {sub.purchaseDate && ` · Bought ${formatDate(sub.purchaseDate)}`}
            {sub.lastRenewedOn && ` · Last renewed ${formatDate(sub.lastRenewedOn)}`}
          </p>

          {(sub.username || sub.hasPassword) && (
            <dl className="mt-3 grid gap-2 sm:grid-cols-2">
              {sub.username && <UsernameLine username={sub.username} />}
              {sub.hasPassword && <PasswordLine id={sub.id} name={sub.name} />}
            </dl>
          )}

          {sub.notes && (
            <p className="mt-3 whitespace-pre-line border-l-2 border-line pl-3 text-label text-ink2">
              {sub.notes}
            </p>
          )}
        </div>

        {/* A fixed width from sm up, so every card's buttons line up down the list. */}
        <div className="flex flex-wrap gap-2 sm:w-32 sm:shrink-0 sm:flex-col sm:items-stretch">
          {/*
            Anything with a term, and anything else that still has a date to run out on —
            a one-time licence that lapses after three years is renewed like any other.
          */}
          {(isRecurringCycle(sub.billingCycle) || sub.expiryDate !== null) && (
            <Button
              size="sm"
              variant={standing === 'active' || standing === 'open' ? 'secondary' : 'primary'}
              onClick={onRenew}
            >
              Renew
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={onEdit}>
            Edit
          </Button>
          {sub.loginUrl && (
            <a
              href={sub.loginUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-ghost btn-sm"
            >
              Open site ↗
            </a>
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * Copies text, and says whether it worked.
 *
 * The clipboard API exists only on a secure origin — a console opened over plain http on
 * the office network has none — so failure is an expected outcome, not an exception.
 */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function useFlag(ms: number): [boolean, () => void] {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = window.setTimeout(() => setOn(false), ms);
    return () => window.clearTimeout(timer);
  }, [on, ms]);
  return [on, () => setOn(true)];
}

function UsernameLine({ username }: { username: string }) {
  const [copied, flagCopied] = useFlag(2_000);

  return (
    <div className="min-w-0">
      <dt className="font-mono text-label uppercase tracking-[0.08em] text-ink3">Username</dt>
      <dd className="mt-0.5 flex items-center gap-2">
        <span className="select-all truncate font-mono text-body text-ink">{username}</span>
        <button
          type="button"
          onClick={() => void copyText(username).then((ok) => ok && flagCopied())}
          className="shrink-0 font-mono text-label uppercase tracking-[0.12em] text-ink3 hover:text-brand-ink"
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
        <span role="status" className="sr-only">
          {copied ? 'Username copied' : ''}
        </span>
      </dd>
    </div>
  );
}

/**
 * The saved password: dots until asked for, then the password for thirty seconds.
 *
 * Fetched once per showing and held only in this component's state — not in the page's
 * data, not in the request cache — so it is gone when the card unmounts, when the timer
 * runs out, or when the subscription changes (the card is keyed on that).
 */
function PasswordLine({ id, name }: { id: string; name: string }) {
  const [password, setPassword] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, flagCopied] = useFlag(2_000);
  const [note, setNote] = useState<string | null>(null);
  const alert = useAlert();

  useEffect(() => {
    if (password === null) return;
    const timer = window.setTimeout(() => setPassword(null), REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [password]);

  const fetchPassword = useCallback(async (): Promise<string | null> => {
    if (password !== null) return password;
    setBusy(true);
    try {
      const result = await alert.run(() =>
        authedFetch<{ password: string | null }>(`/owner/subscriptions/${id}/password`, {
          method: 'POST',
        }),
      );
      return result?.password ?? null;
    } finally {
      setBusy(false);
    }
  }, [alert, id, password]);

  const show = useCallback(async () => {
    if (password !== null) {
      setPassword(null);
      return;
    }
    setPassword(await fetchPassword());
  }, [fetchPassword, password]);

  const copy = useCallback(async () => {
    const value = await fetchPassword();
    if (value === null) return;
    if (await copyText(value)) {
      flagCopied();
      setNote(null);
    } else {
      // No clipboard here — show it instead, so it can be selected and copied by hand.
      setPassword(value);
      setNote('Copying is blocked on this connection. Select the password and copy it.');
    }
  }, [fetchPassword, flagCopied]);

  return (
    <div className="min-w-0">
      <dt className="font-mono text-label uppercase tracking-[0.08em] text-ink3">Password</dt>
      <dd className="mt-0.5 flex items-center gap-2">
        <span
          className={`truncate font-mono text-body text-ink ${password !== null ? 'select-all' : ''}`}
          aria-label={password !== null ? `Password for ${name}` : 'Password hidden'}
        >
          {password ?? '••••••••••'}
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => void show()}
          aria-pressed={password !== null}
          className="shrink-0 font-mono text-label uppercase tracking-[0.12em] text-ink3 hover:text-brand-ink disabled:opacity-50"
        >
          {password !== null ? 'Hide' : 'Show'}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void copy()}
          className="shrink-0 font-mono text-label uppercase tracking-[0.12em] text-ink3 hover:text-brand-ink disabled:opacity-50"
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
        <span role="status" className="sr-only">
          {copied ? 'Password copied' : ''}
        </span>
      </dd>
      {note && <p className="mt-1 text-label text-warn">{note}</p>}
    </div>
  );
}

function SubscriptionDrawer({
  open,
  existing,
  onClose,
  onSaved,
}: {
  open: boolean;
  existing: Subscription | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(existing?.name ?? '');
  const [provider, setProvider] = useState(existing?.provider ?? '');
  const [loginUrl, setLoginUrl] = useState(existing?.loginUrl ?? '');
  const [username, setUsername] = useState(existing?.username ?? '');
  const [password, setPassword] = useState('');
  const [removePassword, setRemovePassword] = useState(false);
  const [price, setPrice] = useState(existing?.price ?? '');
  const [currency, setCurrency] = useState(existing?.currency ?? 'INR');
  const [billingCycle, setBillingCycle] = useState<SubscriptionCycle>(
    existing?.billingCycle ?? 'yearly',
  );
  /** Text, not a number: the box may be empty mid-edit, and the server says what is wrong. */
  const [billingInterval, setBillingInterval] = useState(
    String(existing?.billingInterval ?? 1),
  );
  const recurring = isRecurringCycle(billingCycle);
  const [purchaseDate, setPurchaseDate] = useState(existing?.purchaseDate ?? '');
  const [expiryDate, setExpiryDate] = useState(existing?.expiryDate ?? '');
  const [autoRenew, setAutoRenew] = useState(existing?.autoRenew ?? false);
  const [notes, setNotes] = useState(existing?.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const alert = useAlert();

  /*
   * Bought on a date, renewed every so often: the expiry is usually one cycle on. Offered,
   * not filled in — a plan bought mid-term or on a trial ends somewhere else.
   */
  const intervalNumber = Number(billingInterval) || 1;
  const suggestedExpiry =
    purchaseDate && !expiryDate ? addCycle(purchaseDate, billingCycle, intervalNumber) : null;

  const save = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      setSaving(true);

      /*
       * The password follows keep / remove / replace (SubscriptionUpsertRequest): left
       * out to keep it, null to remove it, a value to save that one instead.
       */
      const passwordPart = removePassword ? { password: null } : password ? { password } : {};

      await alert.run(async () => {
        await authedFetch(
          existing ? `/owner/subscriptions/${existing.id}` : '/owner/subscriptions',
          {
            method: existing ? 'PUT' : 'POST',
            body: {
              name,
              provider,
              loginUrl,
              username,
              ...passwordPart,
              price,
              currency,
              billingCycle,
              // Only a cycle with a term has a count; the others are always 1.
              billingInterval: recurring ? billingInterval : 1,
              purchaseDate: purchaseDate || null,
              expiryDate: expiryDate || null,
              autoRenew,
              notes,
            },
          },
        );
        onSaved();
      });
      setSaving(false);
    },
    [
      alert,
      existing,
      name,
      provider,
      loginUrl,
      username,
      password,
      removePassword,
      price,
      currency,
      billingCycle,
      billingInterval,
      recurring,
      purchaseDate,
      expiryDate,
      autoRenew,
      notes,
      onSaved,
    ],
  );

  const remove = useCallback(async () => {
    if (!existing) return;
    setConfirmDelete(false);
    setSaving(true);
    await alert.run(async () => {
      await authedFetch(`/owner/subscriptions/${existing.id}`, { method: 'DELETE' });
      onSaved();
    });
    setSaving(false);
  }, [alert, existing, onSaved]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={existing ? `Edit ${existing.name}` : 'Add subscription'}
      footer={
        <div className="flex gap-2">
          {existing && (
            <Button
              variant="leave"
              onClick={() => setConfirmDelete(true)}
              disabled={saving}
              disabledReason="Saving."
            >
              Delete
            </Button>
          )}
          <Button variant="secondary" className="flex-1" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="subscription-form"
            className="flex-1"
            disabled={saving || name.trim().length === 0}
            disabledReason={saving ? 'Saving.' : 'Give it a name first.'}
          >
            {saving ? 'Saving…' : existing ? 'Save' : 'Add'}
          </Button>
        </div>
      }
    >
      {open && (
        <form id="subscription-form" onSubmit={save} className="space-y-4">
          <Field
            label="Name"
            required
            value={name}
            onChange={setName}
            maxLength={SUBSCRIPTION_LIMITS.name}
            placeholder="Google Workspace"
          />
          <Field
            label="Provider"
            optional
            value={provider}
            onChange={setProvider}
            maxLength={SUBSCRIPTION_LIMITS.provider}
            placeholder="Google"
          />
          <Field
            label="Login or renewal link"
            optional
            // NOT type="url": the browser would refuse "admin.google.com" before the server
            // ever got to put https:// in front of it, which is the address people type.
            value={loginUrl}
            onChange={setLoginUrl}
            placeholder="admin.google.com"
            hint="Where you sign in to manage or pay for it."
          />

          <Field
            label="Username or email"
            optional
            value={username}
            onChange={setUsername}
            autoComplete="off"
            maxLength={SUBSCRIPTION_LIMITS.username}
          />
          <Field
            label="Password"
            optional
            type="password"
            value={password}
            onChange={(value) => {
              setPassword(value);
              if (value) setRemovePassword(false);
            }}
            // "new-password" stops the browser offering the OWNER's own console password
            // here, and stops it offering to save this one as theirs.
            autoComplete="new-password"
            maxLength={SUBSCRIPTION_LIMITS.password}
            placeholder={existing?.hasPassword ? 'Saved — leave blank to keep it' : undefined}
            hint="Stored encrypted. Only you can see it, and each time it is shown is recorded."
          />
          {existing?.hasPassword && !password && (
            <label className="flex items-start gap-2 text-body">
              <input
                type="checkbox"
                className="mt-1"
                checked={removePassword}
                onChange={(event) => setRemovePassword(event.target.checked)}
              />
              <span>Remove the saved password</span>
            </label>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Field
              label="Price"
              optional
              value={price}
              onChange={setPrice}
              placeholder="1499"
              hint={
                billingCycle === 'pay_per_use'
                  ? 'A typical bill. Not counted in the yearly cost.'
                  : undefined
              }
            />
            <Select
              label="Currency"
              placeholder={false}
              value={currency}
              onChange={setCurrency}
              options={CURRENCIES.includes(currency) ? CURRENCIES : [currency, ...CURRENCIES]}
            />
          </div>

          {/*
            Monthly and Yearly are UNITS — the box beside them says how many: every 2
            months, every 3 years. One-time and pay-per-use have no term, so no box.
          */}
          <div className={recurring ? 'grid grid-cols-2 gap-3' : undefined}>
            <Select
              label="Billing"
              placeholder={false}
              value={billingCycle}
              onChange={(value) => setBillingCycle(value as SubscriptionCycle)}
              options={BILLING_OPTIONS}
            />
            {recurring && (
              <Field
                label={
                  billingCycle === 'monthly'
                    ? 'Every how many months?'
                    : 'Every how many years?'
                }
                required
                inputMode="numeric"
                value={billingInterval}
                // Digits only, at most two — the server's bound is 99.
                onChange={(value) =>
                  setBillingInterval(
                    value
                      .replace(/\D/g, '')
                      .slice(0, String(SUBSCRIPTION_INTERVAL_MAX).length),
                  )
                }
                hint={
                  billingCycle === 'monthly'
                    ? '1 = every month, 3 = every quarter'
                    : '1 = every year, 2 = every two years'
                }
              />
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field
              label="Purchase date"
              optional
              type="date"
              value={purchaseDate}
              onChange={setPurchaseDate}
            />
            <Field
              label="Expiry date"
              optional
              type="date"
              value={expiryDate}
              onChange={setExpiryDate}
            />
          </div>
          {suggestedExpiry && (
            <button
              type="button"
              onClick={() => setExpiryDate(suggestedExpiry)}
              className="text-label text-brand-ink underline underline-offset-2"
            >
              Set expiry to {formatDate(suggestedExpiry)} (
              {cycleLabel(billingCycle, intervalNumber).toLowerCase()})
            </button>
          )}

          <label className="flex items-start gap-2 text-body">
            <input
              type="checkbox"
              className="mt-1"
              checked={autoRenew}
              onChange={(event) => setAutoRenew(event.target.checked)}
            />
            <span>
              Renews automatically
              <span className="block text-label text-ink3">
                The provider charges a saved card. Still worth watching — a card that has
                expired is the usual reason these lapse.
              </span>
            </span>
          </label>

          <Textarea
            label="Notes"
            optional
            value={notes}
            onChange={setNotes}
            maxLength={SUBSCRIPTION_LIMITS.notes}
            hint="Plan name, licence count, who to call. Not shown in the change history."
          />
        </form>
      )}

      <ConfirmDialog
        open={confirmDelete}
        destructive
        title={`Delete ${existing?.name ?? 'this subscription'}?`}
        message={
          'Its login, its saved password and its whole renewal history are removed. ' +
          'This cannot be undone.\n\nIf you have simply stopped paying for it, you can ' +
          'leave it here — it will show as expired.'
        }
        confirmLabel="Delete"
        busy={saving}
        busyLabel="Deleting…"
        onConfirm={() => void remove()}
        onCancel={() => setConfirmDelete(false)}
      />
    </Drawer>
  );
}

function RenewDrawer({
  sub,
  today,
  onClose,
  onSaved,
}: {
  sub: Subscription | null;
  today: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const historyPath = sub ? `/owner/subscriptions/${sub.id}/renewals` : null;
  const history = useApi<{ renewals: SubscriptionRenewal[] }>(historyPath);
  const renewals = history.data?.renewals ?? [];

  const [renewedOn, setRenewedOn] = useState(today);
  const [newExpiry, setNewExpiry] = useState(
    () =>
      (sub
        ? suggestedRenewalExpiry(sub.expiryDate, sub.billingCycle, sub.billingInterval, today)
        : null) ?? '',
  );
  const [price, setPrice] = useState(sub?.price ?? '');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  const save = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      if (!sub || !historyPath) return;
      setSaving(true);
      await alert.run(async () => {
        await authedFetch(`/owner/subscriptions/${sub.id}/renew`, {
          method: 'POST',
          body: { renewedOn, newExpiry, price, notes },
        });
        invalidate(historyPath);
        onSaved();
      });
      setSaving(false);
    },
    [alert, sub, historyPath, renewedOn, newExpiry, price, notes, onSaved],
  );

  return (
    <Drawer
      open={sub !== null}
      onClose={onClose}
      title={sub ? `Renew ${sub.name}` : ''}
      footer={
        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="renew-form"
            className="flex-1"
            disabled={saving || !renewedOn || !newExpiry}
            disabledReason={saving ? 'Saving.' : 'Choose the new expiry date.'}
          >
            {saving ? 'Saving…' : 'Record renewal'}
          </Button>
        </div>
      }
    >
      {sub && (
        <div className="space-y-6">
          <div className="space-y-2">
            <p className="text-body text-ink2">
              {sub.expiryDate
                ? `${sub.daysLeft !== null && sub.daysLeft < 0 ? 'Ran out' : 'Paid up until'} ${formatDate(sub.expiryDate)}.`
                : 'No expiry date on record yet.'}{' '}
              Pay the provider first, then record it here so the new date is tracked.
            </p>
            {sub.loginUrl && (
              <a
                href={sub.loginUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary btn-sm"
              >
                Open {sub.provider ?? sub.name} to pay ↗
              </a>
            )}
          </div>

          <form id="renew-form" onSubmit={save} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <Field
                label="Renewed on"
                required
                type="date"
                value={renewedOn}
                onChange={setRenewedOn}
              />
              <Field
                label="New expiry date"
                required
                type="date"
                value={newExpiry}
                onChange={setNewExpiry}
              />
            </div>
            <Field
              label={`Amount paid (${sub.currency})`}
              optional
              value={price}
              onChange={setPrice}
              hint="Becomes the subscription's price from now on."
            />
            <Field
              label="Note"
              optional
              value={notes}
              onChange={setNotes}
              maxLength={SUBSCRIPTION_LIMITS.renewalNotes}
              placeholder="Paid by company card, invoice #…"
            />
          </form>

          <section>
            <h3 className="border-b border-line pb-2 font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
              Renewal history
            </h3>
            {history.loading && !history.data ? (
              <p className="mt-3 text-label text-ink3">Loading…</p>
            ) : history.error ? (
              <p role="alert" className="mt-3 text-label text-leave">
                {history.error}
              </p>
            ) : renewals.length === 0 ? (
              <p className="mt-3 text-label text-ink3">
                Not renewed here yet. Each renewal you record is kept, with what it cost.
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {renewals.map((renewal) => (
                  <li key={renewal.id} className="tnum py-2 text-label text-ink2">
                    <span className="font-medium text-ink">
                      {formatDate(renewal.renewedOn)}
                    </span>
                    {' — '}
                    {renewal.price !== null
                      ? `${formatPrice(renewal.price, renewal.currency)}, `
                      : ''}
                    until {formatDate(renewal.newExpiry)}
                    {renewal.renewedBy && (
                      <span className="text-ink3"> · by {renewal.renewedBy}</span>
                    )}
                    {renewal.notes && <span className="block text-ink3">{renewal.notes}</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </Drawer>
  );
}
