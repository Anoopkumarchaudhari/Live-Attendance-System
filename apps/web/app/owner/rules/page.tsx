'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { WEEKDAY_LABELS } from '@liveattendance/shared';
import { useAlert } from '../../../components/ui/AlertDialog';
import { authedFetch, formatMoney, useApi } from '../../../lib/useApi';
import { formatWorkedHours, parseWorkedHours } from '../../../lib/dates';
import { Chevron, RuleCard } from '../../../components/console/RuleCard';
import { OfficeWifiCard } from '../../../components/console/OfficeWifiCard';
import { Collapse } from '../../../components/motion/FormStep';
import { Segmented } from '../../../components/ui/Segmented';
import { EmployeePicker } from '../../../components/console/EmployeePicker';
import type { FilterableEmployee } from '../../../components/console/EmployeeFilter';
import {
  SECTION_LABEL,
  assignAll,
  assignMember,
  heldElsewhere,
  nextVariantKey,
  sectionChanged,
  toDrafts,
  toPayload,
  variantProblems,
  variantTitle,
  type RuleSection,
  type VariantDraft,
} from '../../../lib/ruleOverrides';
import {
  CARD_SECTION,
  CARD_TITLE,
  CHECK_KEYS,
  CHECK_LABEL,
  DAY_NAMES,
  RULE_CARDS,
  WEEK_PRESETS,
  cardFieldsDirty,
  cardSummary,
  cardsPayload,
  checkExplanation,
  dropCards,
  groupSummary,
  toggleCheck,
  setCardOrPhone,
  cardOrPhone,
  weekModeOf,
  type CheckValues,
  type Geofence,
  type RuleCard as RuleCardId,
  type Rules,
} from '../../../lib/ruleCards';
import { ListSkeleton, ErrorNote } from '../../../components/ui/primitives';
import { CONTROL } from '../../../components/ui/Form';

/**
 * THE MAP IS ITS OWN CHUNK. It sits inside the collapsed Area card, and the map library came
 * with every load of this page whether or not the card was ever opened. Loaded on demand,
 * with a placeholder of the picker's height so opening the card does not jump.
 *
 * `MapsPreload` comes from the same module, mounted once the rules have loaded — so the chunk
 * and Google's script are both downloading while the owner reads, and the map is ready by
 * the time the card is opened.
 */
const GeofencePicker = dynamic(
  () => import('../../../components/console/GeofencePicker').then((m) => m.GeofencePicker),
  {
    ssr: false,
    loading: () => <div aria-hidden="true" className="skeleton h-[520px] w-full rounded-ctl bg-line/25" />,
  },
);
const MapsPreload = dynamic(
  () => import('../../../components/console/GeofencePicker').then((m) => m.MapsPreload),
  { ssr: false },
);

/**
 * §8.7 — the rules screen.
 *
 * Saving diffs against the current row, writes an audit entry with before/after, and
 * invalidates the rules cache. PROSPECTIVE ONLY: every attendance row carries its own
 * rules_snapshot, so changing a cutoff today cannot re-derive last month.
 *
 * SINCE 0039 A CARD HAS A DEFAULT AND, OPTIONALLY, GROUPS. The values at the top of each
 * card are what everybody is judged by unless they are named in a group below it; a
 * group is a copy of the card's fields with its own values and a list of tick boxes. The
 * same field components draw both, so a group can never offer a control the default
 * lacks, or vice versa. Employee IDs and Pay defaults have no groups — see the migration
 * for why those two are one-per-company by nature.
 */

/** Each card's values — the fields a group of it carries. Mirrors the shared schema. */
interface SectionValues {
  week: { weekOffDays: number[] };
  cutoffs: { workdayStart: string; halfDayAfter: string; absentAfter: string };
  hours: { minFullDayMinutes: number; minHalfDayMinutes: number };
  check: CheckValues;
  area: { geofence: Geofence };
  leave: { paidLeavePerMonth: number };
  overtime: {
    nightCutoff: string;
    overtimeAfterMinutes: number;
    overtimeCapMinutes: number;
    overtimeNeedsApproval: boolean;
    checkoutReminderMinutes: number;
  };
}

type Drafts = { [S in RuleSection]: VariantDraft<SectionValues[S]>[] };

/** A group as GET /owner/rules/overrides sends it. */
type ApiOverride = {
  [S in RuleSection]: {
    id: string;
    section: S;
    label: string | null;
    values: SectionValues[S];
    memberIds: string[];
  };
}[RuleSection];

function emptyDrafts(): Drafts {
  return { week: [], cutoffs: [], hours: [], check: [], area: [], leave: [], overtime: [] };
}

/** The API's flat list, sorted into one list per card. A switch, so each push is typed. */
function groupBySection(list: readonly ApiOverride[]): Drafts {
  const drafts = emptyDrafts();
  for (const override of list) {
    switch (override.section) {
      case 'week':
        drafts.week.push(...toDrafts([override]));
        break;
      case 'cutoffs':
        drafts.cutoffs.push(...toDrafts([override]));
        break;
      case 'hours':
        drafts.hours.push(...toDrafts([override]));
        break;
      case 'check':
        drafts.check.push(...toDrafts([override]));
        break;
      case 'area':
        drafts.area.push(...toDrafts([override]));
        break;
      case 'leave':
        drafts.leave.push(...toDrafts([override]));
        break;
      case 'overtime':
        drafts.overtime.push(...toDrafts([override]));
        break;
    }
  }
  return drafts;
}

const WEEK_OPTIONS = [
  { value: 'mon_fri' as const, label: 'Mon – Fri' },
  { value: 'mon_sat' as const, label: 'Mon – Sat' },
  { value: 'custom' as const, label: 'Custom' },
];

/**
 * The three ways a punch is proved, as tick boxes (0040).
 *
 * Tick boxes rather than the segmented control this was, because the choices are no
 * longer two alternatives: Location goes with either of the other two or stands alone.
 * The rules — Face and Card scan never both REQUIRED, at least one of the three — are
 * applied by `toggleCheck` as the boxes are pressed, so the screen can never hold a
 * setting the server would refuse. The hint under the boxes says what pressing one does
 * to another, so a box that unticks itself is not a surprise.
 *
 * Under Card scan sits one more choice (0044): the card ONLY, or the card OR the phone —
 * for a workforce where some people carry a smartphone and some only an ID card.
 */
const CHECK_HINT =
  'Face and Card scan are two ways of proving who is punching. With "Card only" one ' +
  'replaces the other; with "Card or phone" staff use whichever they have. Location goes ' +
  'with any of them, or stands alone.';

const field = CONTROL;
const labelText = 'block text-label font-medium text-ink2';

export default function RulesPage() {
  const { data, error, loading, reload } = useApi<Rules>('/owner/rules');
  const overrides = useApi<{ overrides: ApiOverride[] }>('/owner/rules/overrides');
  /*
   * The roster, for the tick boxes in every group. Silent: a rules page that loaded fine
   * should not raise a dialog because the list of names did not — the pickers say
   * "loading" and the defaults are still editable.
   */
  const roster = useApi<{ employees: FilterableEmployee[] }>('/owner/employees', {
    silent: true,
  });
  const [draft, setDraft] = useState<Partial<Rules> | null>(null);
  /**
   * The groups as edited, BY SECTION, and only the sections touched — an untouched
   * section stays whatever the server sent, and is not sent back. Null is "nothing
   * touched", the same shape as `draft` above.
   */
  const [variantDraft, setVariantDraft] = useState<Partial<Drafts> | null>(null);
  /**
   * The cards being saved right now, or null. ONE PATCH AT A TIME: two in flight could
   * land in either order, and the second reload would show whichever finished last.
   */
  const [saving, setSaving] = useState<readonly RuleCardId[] | null>(null);
  /**
   * Which cards are open. ALL SHUT TO BEGIN WITH: folded, the nine cards are nine lines
   * saying what each rule is, and the owner opens the one they came for. A card keeps
   * its unsaved edits when it is folded — the draft lives here, not in the fields — and
   * says so in its heading.
   */
  const [open, setOpen] = useState<ReadonlySet<RuleCardId>>(() => new Set());
  /**
   * The groups open for editing, by key. A new group opens; a saved one folds to its
   * name and a line saying what it does and who it is for. Held here rather than in
   * each list so a save can fold the groups it has just sent.
   */
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(() => new Set());
  const alert = useAlert();

  const loadedVariants = useMemo(
    () => groupBySection(overrides.data?.overrides ?? []),
    [overrides.data],
  );
  const employees = roster.data?.employees ?? [];
  const nameOf = useMemo(() => {
    const names = new Map(employees.map((e) => [e.id, e.name] as const));
    return (id: string) => names.get(id);
  }, [employees]);

  if (loading && !data) return <ListSkeleton rows={4} label="Loading…" />;
  // Only the first load has nothing to fall back on; a refetch that fails keeps what is
  // on screen and is reported above it.
  if (error && !data) return <ErrorNote message={error} onRetry={reload} retrying={loading} />;
  if (!data) return null;

  const current: Rules = { ...data, ...draft };
  const set = <K extends keyof Rules>(key: K, value: Rules[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  const setGeofence = (patch: Partial<Geofence>) =>
    setDraft((d) => ({
      ...d,
      geofence: { ...current.geofence, ...patch },
    }));

  const variants: Drafts = { ...loadedVariants, ...variantDraft };
  const setVariants = <S extends RuleSection>(section: S, next: Drafts[S]) =>
    setVariantDraft((d) => ({ ...d, [section]: next }));

  /*
   * Read as "a list of variants of whatever shape": the helpers below care about keys,
   * ids and members, never about which card's values a list carries, and TypeScript
   * cannot correlate `drafts[section]` with its own section inside a loop over them.
   */
  const listOf = (drafts: Drafts, section: RuleSection): readonly VariantDraft<unknown>[] =>
    drafts[section];

  const sectionDirty = (section: RuleSection) =>
    variantDraft?.[section] !== undefined &&
    sectionChanged(listOf(loadedVariants, section), listOf(variants, section));

  /**
   * EACH CARD SAVES ON ITS OWN. A card is unsaved when its values moved or its groups
   * did; its problems are the reasons its groups cannot be sent as drafted. The field
   * checks (a cutoff out of order, seven days off) are said beside the field and again
   * by the server, which names the field it refused.
   */
  const cardDirty = (card: RuleCardId) => {
    const section = CARD_SECTION[card];
    return cardFieldsDirty(data, draft, card) || (section !== null && sectionDirty(section));
  };
  const cardProblems = (card: RuleCardId) => {
    const section = CARD_SECTION[card];
    return section === null ? [] : variantProblems(listOf(variants, section));
  };
  const dirtyCards = RULE_CARDS.filter(cardDirty);
  const blockedCards = dirtyCards.filter((card) => cardProblems(card).length > 0);

  const toggle = (card: RuleCardId) =>
    setOpen((was) => {
      const next = new Set(was);
      if (next.has(card)) next.delete(card);
      else next.add(card);
      return next;
    });

  const setGroupOpen = (key: string, isOpen: boolean) =>
    setOpenGroups((was) => {
      if (was.has(key) === isOpen) return was;
      const next = new Set(was);
      if (isOpen) next.add(key);
      else next.delete(key);
      return next;
    });

  /** Forget these cards' edits — after a save, or on Discard. Other cards keep theirs. */
  const discard = (cards: readonly RuleCardId[]) => {
    setDraft((d) => dropCards(d, cards));
    setVariantDraft((d) => {
      if (!d) return null;
      const rest = { ...d };
      for (const card of cards) {
        const section = CARD_SECTION[card];
        if (section) delete rest[section];
      }
      return Object.keys(rest).length === 0 ? null : rest;
    });
  };

  const save = async (cards: readonly RuleCardId[]) => {
    setSaving(cards);
    /*
     * `alert.run` carries the server's field list through to the dialog, so a rejected
     * value is named rather than reported as "Could not save the rules."
     */
    await alert.run(async () => {
      /*
       * A CARD'S GROUPS GO IN THE SAME REQUEST AS ITS DEFAULT, and only when they
       * changed. One PATCH is one transaction on the server: a default and the groups
       * that depart from it are one decision, and half of it landing is the wrong state.
       * Each variant names its section because the server validates a group's fields by
       * which card it is a copy of.
       */
      const sections = cards
        .map((card) => CARD_SECTION[card])
        .filter(
          (section): section is RuleSection => section !== null && sectionDirty(section),
        );
      const overridesBody = Object.fromEntries(
        sections.map((section) => [
          section,
          toPayload(listOf(variants, section)).map((variant) => ({ ...variant, section })),
        ]),
      );

      await authedFetch('/owner/rules', {
        method: 'PATCH',
        body: {
          ...cardsPayload(data, draft, cards),
          ...(sections.length > 0 ? { overrides: overridesBody } : {}),
        },
      });
      discard(cards);
      // The groups just saved fold to their summary lines: name, values, people.
      setOpenGroups((was) => {
        const next = new Set(was);
        for (const card of cards) {
          const section = CARD_SECTION[card];
          if (!section) continue;
          for (const variant of listOf(variants, section)) next.delete(variant.key);
        }
        return next;
      });
      reload();
      if (sections.length > 0) overrides.reload();
      const only = cards.length === 1 ? cards[0] : undefined;
      alert.show({
        tone: 'success',
        title: only ? `${CARD_TITLE[only]} saved` : 'Rules saved',
        message:
          'This applies from now on. Attendance already recorded keeps the rules that applied on its own day.',
      });
    });
    setSaving(null);
  };

  /** Everything a card's group list needs that is the same for every card. */
  const groupProps = {
    rules: current,
    employees,
    rosterLoading: roster.loading && !roster.data,
    nameOf,
    openGroups,
    setGroupOpen,
  };

  /** The heading, the one-line summary, and the fold state — the same for every card. */
  const cardProps = (card: RuleCardId) => {
    const n = RULE_CARDS.indexOf(card) + 1;
    const section = CARD_SECTION[card];
    return {
      title: `${n}. ${CARD_TITLE[card]}`,
      meta: `Rule ${String(n).padStart(2, '0')}`,
      summary: cardSummary(card, current, section ? variants[section].length : 0),
      open: open.has(card),
      onToggle: () => toggle(card),
      dirty: cardDirty(card),
    };
  };

  /** The Save and Discard at the foot of a card. */
  const actionsFor = (card: RuleCardId) => (
    <CardActions
      card={card}
      dirty={cardDirty(card)}
      problems={cardProblems(card)}
      saving={saving}
      onSave={() => void save([card])}
      onDiscard={() => discard([card])}
    />
  );

  const weekMode = weekModeOf(current.weekOffDays);
  const [firstDirty] = dirtyCards;

  return (
    <div className="space-y-6">
      {/* Renders nothing: warms the map before the Area card is opened — see MapsPreload. */}
      <MapsPreload />
      {/* Saving reports through the alert dialog, which can show WHICH field the
          server rejected — this form has a dozen of them. */}

      {/* ---- 1. working week ------------------------------------------- */}
      <RuleCard {...cardProps('week')}>
        <DefaultCaption hasGroups={variants.week.length > 0} />
        <WeekFields
          value={{ weekOffDays: current.weekOffDays }}
          onChange={(v) => set('weekOffDays', v.weekOffDays)}
        />
        <p className="mt-3 text-label text-ink3">
          {weekMode === 'custom'
            ? 'Pick the days that are week offs.'
            : weekMode === 'mon_fri'
              ? 'Saturday and Sunday are week offs for everyone not in a group.'
              : 'Sunday is the only week off for everyone not in a group.'}
        </p>
        <GroupList
          section="week"
          variants={variants.week}
          onChange={(next) => setVariants('week', next)}
          defaults={{ weekOffDays: [...current.weekOffDays] }}
          hint="A group gets its own days off. Head office on Monday to Friday while the floor works Saturdays, for example."
          {...groupProps}
        >
          {(values, update) => <WeekFields value={values} onChange={update} />}
        </GroupList>
        {actionsFor('week')}
      </RuleCard>

      {/* ---- 2. day cutoffs ------------------------------------------- */}
      <RuleCard {...cardProps('cutoffs')}>
        <DefaultCaption hasGroups={variants.cutoffs.length > 0} />
        <CutoffFields
          value={{
            workdayStart: current.workdayStart,
            halfDayAfter: current.halfDayAfter,
            absentAfter: current.absentAfter,
          }}
          onChange={(v) => {
            setDraft((d) => ({ ...d, ...v }));
          }}
        />
        <LateReasonField
          required={current.lateReasonRequired}
          onChange={(lateReasonRequired) => setDraft((d) => ({ ...d, lateReasonRequired }))}
        />
        <GroupList
          section="cutoffs"
          variants={variants.cutoffs}
          onChange={(next) => setVariants('cutoffs', next)}
          defaults={{
            workdayStart: current.workdayStart,
            halfDayAfter: current.halfDayAfter,
            absentAfter: current.absentAfter,
          }}
          hint="A later start for a second shift, or an earlier one for the people who open up."
          {...groupProps}
        >
          {(values, update) => <CutoffFields value={values} onChange={update} />}
        </GroupList>
        {actionsFor('cutoffs')}
      </RuleCard>

      {/* ---- 3. working hours ----------------------------------------- */}
      {/*
        A CARD OF ITS OWN, not two more boxes under Day cutoffs.

        Those three answer WHEN SOMEBODY HAS TO ARRIVE; these two answer HOW LONG THEY
        HAVE TO STAY. `deriveDayStatus` reads both — somebody who arrives on time and
        leaves after two hours is not a full day, and no arrival cutoff can express that
        — but they are separate questions, and an owner looking for "working hours" needs
        to be able to find them under that name rather than inside a card about cutoffs.
      */}
      <RuleCard {...cardProps('hours')}>
        <DefaultCaption hasGroups={variants.hours.length > 0} />
        <HoursFields
          value={{
            minFullDayMinutes: current.minFullDayMinutes,
            minHalfDayMinutes: current.minHalfDayMinutes,
          }}
          onChange={(v) => setDraft((d) => ({ ...d, ...v }))}
        />
        <p className="mt-3 text-label text-ink3">
          These count time actually worked between the first check-in and the last check-out —
          not the hours between the cutoffs above.
        </p>
        <GroupList
          section="hours"
          variants={variants.hours}
          onChange={(next) => setVariants('hours', next)}
          defaults={{
            minFullDayMinutes: current.minFullDayMinutes,
            minHalfDayMinutes: current.minHalfDayMinutes,
          }}
          hint="Part-timers, or a shift that is a different length."
          {...groupProps}
        >
          {(values, update) => <HoursFields value={values} onChange={update} />}
        </GroupList>
        {actionsFor('hours')}
      </RuleCard>

      {/* ---- 4. how a punch is proved ---------------------------------- */}
      <RuleCard {...cardProps('check')}>
        <DefaultCaption hasGroups={variants.check.length > 0} />
        <CheckFields
          value={{
            requireFacePunch: current.requireFacePunch,
            requireLocationPunch: current.requireLocationPunch,
            requireQrPunch: current.requireQrPunch,
            phoneWithCard: current.phoneWithCard,
          }}
          onChange={(v) => setDraft((d) => ({ ...d, ...v }))}
        />
        <GroupList
          section="check"
          variants={variants.check}
          onChange={(next) => setVariants('check', next)}
          defaults={{
            requireFacePunch: current.requireFacePunch,
            requireLocationPunch: current.requireLocationPunch,
            requireQrPunch: current.requireQrPunch,
            phoneWithCard: current.phoneWithCard,
          }}
          hint="Face check for the floor, card scan at the gate, one tap for the field team — or any other way round."
          {...groupProps}
        >
          {(values, update) => <CheckFields value={values} onChange={update} compact />}
        </GroupList>
        {actionsFor('check')}
      </RuleCard>

      {/* ---- 5. office area -------------------------------------------- */}
      <RuleCard {...cardProps('area')}>
        <p className="text-body text-ink3">Checked on every punch, in both modes above.</p>
        <DefaultCaption hasGroups={variants.area.length > 0} />
        <AreaFields
          value={{ geofence: current.geofence }}
          onChange={(v) => setGeofence(v.geofence)}
        />
        <GroupList
          section="area"
          variants={variants.area}
          onChange={(next) => setVariants('area', next)}
          defaults={{ geofence: { ...current.geofence } }}
          hint="A second branch, a warehouse, a client site: a group punches at its own place."
          {...groupProps}
        >
          {(values, update) => <AreaFields value={values} onChange={update} />}
        </GroupList>
        {actionsFor('area')}
      </RuleCard>

      {/* ---- 6. employee IDs ------------------------------------------ */}
      <RuleCard {...cardProps('ids')}>
        {data.employeeIdLocked ? (
          <>
            <p className="text-body text-ink2">
              Owner:{' '}
              <span className="font-mono">
                {current.empIdPrefix}
                {current.empIdStart}
              </span>{' '}
              · Next:{' '}
              <span className="font-mono">
                {current.empIdPrefix}
                {current.empIdNext}
              </span>
            </p>
            <p className="mt-2 text-label text-ink3">
              Locked. Codes have already been issued, and renumbering people whose ID cards are
              printed is not something that can be undone.
            </p>
          </>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block">
                <span className={labelText}>Prefix</span>
                <input
                  value={current.empIdPrefix}
                  // Uppercased as it is typed, so the field can never disagree with
                  // the code it is about to generate. The API uppercases too.
                  onChange={(event) =>
                    set('empIdPrefix', event.target.value.toUpperCase().slice(0, 5))
                  }
                  placeholder="GFD"
                  className={`${field} font-mono uppercase`}
                />
                <span className="mt-1.5 block text-label text-ink3">
                  Two to five capital letters.
                </span>
              </label>
              <label className="block">
                <span className={labelText}>Starting number</span>
                <input
                  type="number"
                  min={1}
                  value={current.empIdStart}
                  onChange={(event) => set('empIdStart', Number(event.target.value) || 1)}
                  className={`${field} tnum`}
                />
                <span className="mt-1.5 block text-label text-ink3">
                  This is your own number.
                </span>
              </label>
            </div>

            {/* The preview is the point: the scheme is easier to check as codes than
                as two fields. */}
            <dl className="mt-4 divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">
              <div className="flex items-baseline justify-between gap-4 px-4 py-2.5">
                <dt className="text-label text-ink3">You (owner)</dt>
                <dd className="font-mono text-body font-medium text-ink">
                  {current.empIdPrefix}
                  {current.empIdStart}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-4 px-4 py-2.5">
                <dt className="text-label text-ink3">First employee approved</dt>
                <dd className="font-mono text-body font-medium text-ink">
                  {current.empIdPrefix}
                  {current.empIdStart + 1}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-4 px-4 py-2.5">
                <dt className="text-label text-ink3">Then</dt>
                <dd className="font-mono text-body text-ink3">
                  {current.empIdPrefix}
                  {current.empIdStart + 2}, {current.empIdPrefix}
                  {current.empIdStart + 3}, …
                </dd>
              </div>
            </dl>

            {!/^[A-Z]{2,5}$/.test(current.empIdPrefix) && (
              <p role="alert" className="mt-2 text-label text-absent">
                The prefix has to be two to five letters, e.g. GFD.
              </p>
            )}

            <p className="mt-3 text-label text-ink3">
              Codes are allocated automatically when you approve someone. You can change this
              only until the first employee is approved — after that, renumbering printed ID
              cards cannot be undone.
            </p>

            {cardDirty('ids') && (
              <p role="status" className="mt-2 text-label text-warn">
                Saving this also changes your own code to {current.empIdPrefix}
                {current.empIdStart}.
              </p>
            )}
            {actionsFor('ids')}
          </>
        )}
      </RuleCard>

      {/* ---- 7. pay defaults ------------------------------------------ */}
      <RuleCard {...cardProps('pay')}>
        <p className="text-body text-ink3">
          Applied to each employee&rsquo;s first compensation record when you approve them.
          Changing these does not touch anybody already on the roster — each person&rsquo;s own
          salary, PF, allowance and overtime price are set from Employees.
        </p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className={labelText}>PF %</span>
            <input
              type="number"
              min={0}
              max={100}
              step="0.01"
              value={current.defaultPfPercent}
              onChange={(event) => set('defaultPfPercent', event.target.value)}
              className={`${field} tnum`}
            />
          </label>
          <label className="block">
            <span className={labelText}>Allowance</span>
            <input
              type="number"
              min={0}
              step="0.01"
              value={current.defaultAllowance}
              onChange={(event) => set('defaultAllowance', event.target.value)}
              className={`${field} tnum`}
            />
            <span className="mt-1.5 block text-label text-ink3">
              {formatMoney(String(current.defaultAllowance || '0'))} per month.
            </span>
          </label>
        </div>
        {actionsFor('pay')}
      </RuleCard>

      {/* ---- 8. paid leave -------------------------------------------- */}
      <RuleCard {...cardProps('leave')}>
        <DefaultCaption hasGroups={variants.leave.length > 0} />
        <LeaveFields
          value={{ paidLeavePerMonth: current.paidLeavePerMonth }}
          onChange={(v) => set('paidLeavePerMonth', v.paidLeavePerMonth)}
        />
        <GroupList
          section="leave"
          variants={variants.leave}
          onChange={(next) => setVariants('leave', next)}
          defaults={{ paidLeavePerMonth: current.paidLeavePerMonth }}
          hint="More paid days for long-serving staff, or none for a probation group."
          {...groupProps}
        >
          {(values, update) => <LeaveFields value={values} onChange={update} />}
        </GroupList>
        {actionsFor('leave')}
      </RuleCard>

      {/* ---- 9. night shifts and overtime ------------------------------ */}
      {/*
        A CARD OF ITS OWN, and it answers a question none of the others do.

        Rules 2 and 3 assume a day that starts and ends inside one date. This one is for
        the day that does not — and for the thing that looks exactly like it and is not:
        a person who left at six and forgot to press the button. Neither can be told from
        the other in the data, so what these settings actually control is how much of the
        guessing the product refuses to do.
      */}
      <RuleCard {...cardProps('overtime')}>
        <DefaultCaption hasGroups={variants.overtime.length > 0} />
        <OvertimeFields
          value={{
            nightCutoff: current.nightCutoff,
            overtimeAfterMinutes: current.overtimeAfterMinutes,
            overtimeCapMinutes: current.overtimeCapMinutes,
            overtimeNeedsApproval: current.overtimeNeedsApproval,
            checkoutReminderMinutes: current.checkoutReminderMinutes,
          }}
          onChange={(v) => setDraft((d) => ({ ...d, ...v }))}
          fullDayMinutes={current.minFullDayMinutes}
        />
        <p className="mt-3 text-label text-ink3">
          Approved overtime is paid. Each person&rsquo;s price per hour is on their pay record
          under Employees — a figure you set, or by default their salary spread over a full
          day&rsquo;s hours.
        </p>
        <GroupList
          section="overtime"
          variants={variants.overtime}
          onChange={(next) => setVariants('overtime', next)}
          defaults={{
            nightCutoff: current.nightCutoff,
            overtimeAfterMinutes: current.overtimeAfterMinutes,
            overtimeCapMinutes: current.overtimeCapMinutes,
            overtimeNeedsApproval: current.overtimeNeedsApproval,
            checkoutReminderMinutes: current.checkoutReminderMinutes,
          }}
          hint="A night crew whose shift runs to six in the morning, or a team whose overtime needs no approval."
          {...groupProps}
        >
          {(values, update) => (
            <OvertimeFields
              value={values}
              onChange={update}
              fullDayMinutes={current.minFullDayMinutes}
            />
          )}
        </GroupList>
        {actionsFor('overtime')}
      </RuleCard>

      {/* ---- 10. office Wi-Fi (0046): its own data and its own saves --- */}
      <OfficeWifiCard number={RULE_CARDS.length + 1} />

      {/*
        SAVE ALL, for the owner who changed three rules and would rather press one button
        than open each card again. Shown only while something is unsaved, so a page with
        nothing to save has nothing at the bottom asking to be pressed. Not sticky: the
        phone shell already has a fixed bar along the bottom edge.
      */}
      {firstDirty && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-warn/40 bg-warn-soft/18 p-4"
        >
          <div>
            <p className="text-body text-ink">
              {dirtyCards.length === 1
                ? `${CARD_TITLE[firstDirty]} has unsaved changes.`
                : `${dirtyCards.length} rules have unsaved changes.`}
            </p>
            {blockedCards.length > 0 && (
              <p className="mt-0.5 text-label text-absent">
                Finish the groups in {blockedCards.map((card) => CARD_TITLE[card]).join(', ')}{' '}
                first.
              </p>
            )}
          </div>
          <div className="flex gap-3">
            <button
              type="button"
              disabled={saving !== null || blockedCards.length > 0}
              onClick={() => void save(dirtyCards)}
              className="btn btn-primary"
            >
              {saving && saving.length > 1 ? 'Saving…' : 'Save all changes'}
            </button>
            <button
              type="button"
              disabled={saving !== null}
              onClick={() => discard(dirtyCards)}
              className="btn btn-secondary"
            >
              Discard all
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The Save and Discard at the foot of a card.
 *
 * ONE PER CARD, because one Save for the whole page meant a rejected PF percentage
 * stopped the working week saving with it, and an owner who had changed one rule had
 * to scroll past eight others to find the button. The problems that stop THIS card
 * being sent are listed above its button, so a greyed-out Save is never a mystery.
 */
function CardActions({
  card,
  dirty,
  problems,
  saving,
  onSave,
  onDiscard,
}: {
  card: RuleCardId;
  dirty: boolean;
  problems: readonly string[];
  saving: readonly RuleCardId[] | null;
  onSave: () => void;
  onDiscard: () => void;
}) {
  return (
    <div className="mt-6 border-t border-line pt-4">
      {problems.length > 0 && (
        <ul role="alert" className="mb-3 space-y-1 text-label text-absent">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={saving !== null || !dirty || problems.length > 0}
          onClick={onSave}
          className="btn btn-primary"
        >
          {saving?.includes(card) ? 'Saving…' : 'Save this rule'}
        </button>
        {dirty ? (
          <button
            type="button"
            disabled={saving !== null}
            onClick={onDiscard}
            className="btn btn-secondary"
          >
            Discard changes
          </button>
        ) : (
          <span className="text-label text-ink3">No changes yet.</span>
        )}
      </div>
    </div>
  );
}

/** "Everyone (default)" — drawn only once a card has groups, so a plain card stays plain. */
function DefaultCaption({ hasGroups }: { hasGroups: boolean }) {
  if (!hasGroups) return null;
  return (
    <p className="mb-3 font-mono text-label uppercase tracking-[0.08em] text-ink3">
      Everyone not in a group
    </p>
  );
}

/**
 * A card's groups: each one the card's own fields again, a name, and the tick boxes.
 *
 * GENERIC OVER THE SECTION, so the field components are handed in by the card and this
 * knows nothing about cutoffs or fences — only about adding, naming, removing and
 * assigning. Ticking somebody here takes them out of any other group of the same card
 * (assignMember); the server enforces the same rule, this just keeps the screen honest
 * before it is asked to.
 *
 * EACH GROUP FOLDS. Saved, it is its name and one line — what it changes and who it is
 * for — because a card with three groups open was three screens of tick boxes before
 * the owner reached the next rule. A new group opens, since there is nothing in it to
 * read yet; a save folds whatever it sent. The fold state is the page's, see
 * `openGroups`, so this list stays a function of its props.
 */
function GroupList<S extends RuleSection>({
  section,
  variants,
  onChange,
  defaults,
  hint,
  rules,
  employees,
  rosterLoading,
  nameOf,
  openGroups,
  setGroupOpen,
  children,
}: {
  section: S;
  variants: VariantDraft<SectionValues[S]>[];
  onChange: (next: VariantDraft<SectionValues[S]>[]) => void;
  /** What a new group starts as: the default as it currently stands. */
  defaults: SectionValues[S];
  hint: string;
  /** The rules as they stand, for the line under each group's name. */
  rules: Rules;
  employees: readonly FilterableEmployee[];
  rosterLoading: boolean;
  nameOf: (userId: string) => string | undefined;
  openGroups: ReadonlySet<string>;
  setGroupOpen: (key: string, open: boolean) => void;
  children: (
    values: SectionValues[S],
    update: (patch: Partial<SectionValues[S]>) => void,
  ) => React.ReactNode;
}) {
  const add = () => {
    const key = nextVariantKey();
    onChange([
      ...variants,
      // A deep copy: the geofence is an object, and a group that shared the default's
      // would move the default when its own radius was dragged.
      { key, label: '', values: structuredClone(defaults), memberIds: [] },
    ]);
    setGroupOpen(key, true);
  };

  const replace = (key: string, patch: Partial<VariantDraft<SectionValues[S]>>) =>
    onChange(variants.map((v) => (v.key === key ? { ...v, ...patch } : v)));

  return (
    <div className="mt-5 border-t border-dashed border-line pt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-mono text-label uppercase tracking-[0.08em] text-ink3">
          For specific employees
        </p>
        <button type="button" onClick={add} className="btn btn-secondary btn-sm">
          + Add a group
        </button>
      </div>
      {variants.length === 0 && <p className="mt-2 text-label text-ink3">{hint}</p>}

      <div className="mt-3 space-y-3">
        {variants.map((variant, index) => {
          const selected = new Set(variant.memberIds);
          const elsewhere = heldElsewhere(variants, variant.key);
          const isOpen = openGroups.has(variant.key);
          const bodyId = `${section}-group-${variant.key}`;
          return (
            <section
              key={variant.key}
              aria-label={`${SECTION_LABEL[section]} group ${index + 1}`}
              className="rounded-card border border-line bg-raised/40"
            >
              <header className="flex items-center justify-between gap-2 px-4 py-3">
                <button
                  type="button"
                  onClick={() => setGroupOpen(variant.key, !isOpen)}
                  aria-expanded={isOpen}
                  aria-controls={bodyId}
                  className="flex min-w-0 flex-1 items-start gap-2 text-left"
                >
                  <Chevron open={isOpen} className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="min-w-0">
                    <h3 className="font-display text-body font-semibold uppercase tracking-wide text-ink">
                      {variantTitle(variant, nameOf)}
                    </h3>
                    <span className="mt-0.5 block text-label text-ink2">
                      {groupSummary(section, rules, variant, nameOf)}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onChange(variants.filter((v) => v.key !== variant.key))}
                  className="btn btn-ghost btn-sm shrink-0"
                >
                  Remove group
                </button>
              </header>

              <Collapse open={isOpen}>
                <div id={bodyId} className="border-t border-line px-4 pb-4">
                  <label className="mt-3 block">
                    <span className={labelText}>
                      Group name <span className="font-normal text-ink3">optional</span>
                    </span>
                    <input
                      value={variant.label}
                      maxLength={60}
                      onChange={(event) => replace(variant.key, { label: event.target.value })}
                      placeholder="Night shift, Saturday crew…"
                      className={field}
                    />
                  </label>

                  <div className="mt-4">
                    {children(variant.values, (patch) =>
                      replace(variant.key, { values: { ...variant.values, ...patch } }),
                    )}
                  </div>

                  <div className="mt-4">
                    <span className={labelText}>Applies to</span>
                    <div className="mt-1.5">
                      <EmployeePicker
                        employees={employees}
                        selected={selected}
                        onToggle={(userId, on) =>
                          onChange(assignMember(variants, variant.key, userId, on))
                        }
                        onSelectAll={(ids) => onChange(assignAll(variants, variant.key, ids))}
                        heldBy={(userId) => {
                          const other = elsewhere.get(userId);
                          return other ? variantTitle(other, nameOf) : undefined;
                        }}
                        loading={rosterLoading}
                      />
                    </div>
                    {variant.memberIds.length === 0 && (
                      <p role="alert" className="mt-1.5 text-label text-absent">
                        Tick at least one employee, or remove the group.
                      </p>
                    )}
                  </div>
                </div>
              </Collapse>
            </section>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The field groups — one per card, drawn for the default and again for each group.
// ---------------------------------------------------------------------------

function WeekFields({
  value,
  onChange,
}: {
  value: SectionValues['week'];
  onChange: (next: SectionValues['week']) => void;
}) {
  const mode = weekModeOf(value.weekOffDays);
  return (
    <>
      <Segmented
        label="Working week"
        options={WEEK_OPTIONS}
        value={mode}
        onChange={(next) => {
          // Custom keeps whatever is set, so switching to it never moves the week.
          if (next === 'custom') onChange({ weekOffDays: [...value.weekOffDays] });
          else onChange({ weekOffDays: [...WEEK_PRESETS[next]] });
        }}
      />
      <fieldset className="mt-3">
        <legend className={labelText}>Days off</legend>
        <div className="mt-1.5 flex flex-wrap gap-2">
          {WEEKDAY_LABELS.map((short, index) => {
            const off = value.weekOffDays.includes(index);
            return (
              <label
                key={short}
                title={DAY_NAMES[index]}
                className={`flex cursor-pointer items-center gap-1.5 rounded-pill border px-3 py-1.5 text-body ${
                  off ? 'border-brand bg-brand-wash text-brand-ink' : 'border-line text-ink2'
                }`}
              >
                <input
                  type="checkbox"
                  checked={off}
                  onChange={(event) =>
                    onChange({
                      weekOffDays: event.target.checked
                        ? [...value.weekOffDays, index].sort((a, b) => a - b)
                        : value.weekOffDays.filter((d) => d !== index),
                    })
                  }
                />
                <span className="hidden sm:inline">{DAY_NAMES[index]}</span>
                <span className="sm:hidden">{short}</span>
              </label>
            );
          })}
        </div>
        {value.weekOffDays.length === 7 && (
          <p role="alert" className="mt-2 text-label text-absent">
            At least one day has to be a working day.
          </p>
        )}
      </fieldset>
    </>
  );
}

function CutoffFields({
  value,
  onChange,
}: {
  value: SectionValues['cutoffs'];
  onChange: (patch: Partial<SectionValues['cutoffs']>) => void;
}) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-3">
        <Time
          label="Workday starts"
          value={value.workdayStart}
          onChange={(v) => onChange({ workdayStart: v })}
          hint="When the day is counted from."
        />
        <Time
          label="Half day after"
          value={value.halfDayAfter}
          onChange={(v) => onChange({ halfDayAfter: v })}
          hint="Arriving later than this is a half day."
        />
        <Time
          label="Absent after"
          value={value.absentAfter}
          onChange={(v) => onChange({ absentAfter: v })}
          hint="Later than this counts as absent."
        />
      </div>
      {value.halfDayAfter >= value.absentAfter && (
        <p role="alert" className="mt-3 text-label text-absent">
          The absent cutoff has to be later than the half-day cutoff.
        </p>
      )}
    </>
  );
}

/** 0047 — for the whole company, so it sits beside the cutoffs and not inside a group. */
function LateReasonField({
  required,
  onChange,
}: {
  required: boolean;
  onChange: (required: boolean) => void;
}) {
  const options = [
    {
      value: false,
      label: 'Optional',
      hint: 'Nothing is asked. The employee can write a reason on their Live page.',
    },
    {
      value: true,
      label: 'Required',
      hint: 'The app asks right after the check-in, and reminds twice that day until it is written.',
    },
  ];
  return (
    <fieldset className="mt-4">
      <legend className="text-label font-medium text-ink2">Reason for arriving late</legend>
      {options.map((option) => (
        <label key={option.label} className="mt-2 flex items-start gap-2 text-body">
          <input
            type="radio"
            name="late-reason"
            checked={required === option.value}
            onChange={() => onChange(option.value)}
            className="mt-1"
          />
          <span>
            {option.label}
            <span className="block text-label text-ink3">{option.hint}</span>
          </span>
        </label>
      ))}
      <p className="mt-2 text-label text-ink3">
        A late check-in is always recorded, with or without a reason.
      </p>
    </fieldset>
  );
}

function HoursFields({
  value,
  onChange,
}: {
  value: SectionValues['hours'];
  onChange: (patch: Partial<SectionValues['hours']>) => void;
}) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Duration
          label="Full day"
          minutes={value.minFullDayMinutes}
          onChange={(v) => onChange({ minFullDayMinutes: v })}
          hint="Work at least this long and the day counts in full."
        />
        <Duration
          label="Half day"
          minutes={value.minHalfDayMinutes}
          onChange={(v) => onChange({ minHalfDayMinutes: v })}
          hint="Below this, a day worked is not counted at all."
        />
      </div>
      {/*
        The same refusal the server applies (`minHalfDayMinutes <= minFullDayMinutes`),
        said before the save rather than after it. The whole form goes in one PATCH, so
        a rejection here costs every other rule on the page its save too.
      */}
      {value.minHalfDayMinutes > value.minFullDayMinutes && (
        <p role="alert" className="mt-3 text-label text-absent">
          A half day cannot require more time than a full day.
        </p>
      )}
    </>
  );
}

function CheckFields({
  value,
  onChange,
  compact = false,
}: {
  value: SectionValues['check'];
  onChange: (next: SectionValues['check']) => void;
  /** Inside a group the long explanations are already on the card above. */
  compact?: boolean;
}) {
  const explanation = checkExplanation(value, 'owner');
  return (
    <>
      <fieldset>
        <legend className={labelText}>How a punch is proved</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {CHECK_KEYS.map((key) => {
            const on = value[key];
            // The box that would untick this one, named on it.
            const replaces = cardOrPhone(value)
              ? null
              : key === 'requireFacePunch' && value.requireQrPunch
                ? 'Card scan'
                : key === 'requireQrPunch' && value.requireFacePunch
                  ? 'Face'
                  : null;
            return (
              <label
                key={key}
                className={`flex cursor-pointer items-center gap-2 rounded-pill border px-3 py-2 text-body transition-colors ${
                  on
                    ? 'border-brand bg-brand-wash text-brand-ink'
                    : 'border-line bg-surface text-ink2 hover:border-brand-sub/60'
                }`}
              >
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => onChange(toggleCheck(value, key))}
                />
                <span className="font-medium">{CHECK_LABEL[key]}</span>
                {replaces && <span className="text-label text-ink3">replaces {replaces}</span>}
              </label>
            );
          })}
        </div>
      </fieldset>
      {/*
        THE CARD, ONLY OR AS ONE OF TWO WAYS (0044). Shown only with Card scan ticked —
        without it there is no card to choose between.
      */}
      {value.requireQrPunch && (
        <fieldset className="mt-3">
          <legend className={labelText}>Who uses the card</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {(
              [
                [false, 'Card only', 'Everyone punches with their ID card at the gate.'],
                [true, 'Card or phone', 'Staff with a phone press Check In; others show their card.'],
              ] as const
            ).map(([on, title, help]) => {
              const chosen = cardOrPhone(value) === on;
              return (
                <label
                  key={title}
                  className={`flex min-w-[12rem] flex-1 cursor-pointer items-start gap-2 rounded-ctl border px-3 py-2 text-body transition-colors ${
                    chosen
                      ? 'border-brand bg-brand-wash text-brand-ink'
                      : 'border-line bg-surface text-ink2 hover:border-brand-sub/60'
                  }`}
                >
                  <input
                    type="radio"
                    className="mt-1"
                    checked={chosen}
                    onChange={() => onChange(setCardOrPhone(value, on))}
                  />
                  <span>
                    <span className="block font-medium">{title}</span>
                    <span className="block text-label text-ink3">{help}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}
      {compact ? (
        <p className="mt-2 text-label text-ink3">{explanation.short}</p>
      ) : (
        <>
          <p className="mt-2 text-label text-ink3">{CHECK_HINT}</p>
          <p className="mt-3 text-body text-ink3">{explanation.long}</p>
          {/*
            The honest version, in the place where the decision is made. An owner
            choosing this is choosing it; they should not discover the consequence
            from a dispute six weeks later.
          */}
          {explanation.caution && (
            <p role="status" className="mt-2 text-label text-warn">
              {explanation.caution}
            </p>
          )}
        </>
      )}
    </>
  );
}

function AreaFields({
  value,
  onChange,
}: {
  value: SectionValues['area'];
  onChange: (next: SectionValues['area']) => void;
}) {
  const fence = value.geofence;
  const setFence = (patch: Partial<Geofence>) =>
    onChange({ geofence: { ...fence, ...patch } });
  return (
    <>
      <div className="mt-4">
        <GeofencePicker value={fence} onChange={setFence} />
      </div>

      <div className="mt-6 border-t border-line pt-4">
        <label className="block text-body">
          <span className={labelText}>
            Radius — <span className="tnum">{fence.radiusM}</span> m
          </span>
          <input
            type="range"
            min={10}
            max={500}
            step={5}
            value={fence.radiusM}
            onChange={(event) => setFence({ radiusM: Number(event.target.value) })}
            className="mt-2 w-full"
          />
        </label>
        <p className="mt-1 text-label text-ink3">
          Staff can only record attendance inside this circle. Phone GPS is accurate to about
          5–20 m, so a radius near the low end will flag ordinary drift.
        </p>

        <label className="mt-4 flex items-start gap-2 text-body">
          <input
            type="checkbox"
            className="mt-1"
            checked={fence.strict}
            onChange={(event) => setFence({ strict: event.target.checked })}
          />
          <span>
            Reject punches outside the area
            <span className="block text-label text-ink3">
              Off by default. Phone GPS is accurate to 5–20 m, so a hard boundary turns
              ordinary drift into somebody unable to start work. Left off, those punches are
              recorded and flagged instead.
            </span>
          </span>
        </label>

        {fence.strict && fence.radiusM < 50 && (
          <p role="alert" className="mt-2 text-label text-warn">
            At {fence.radiusM} m a strict fence is smaller than GPS error — expect staff
            standing in the office to be refused. Widen the radius first, or leave rejection
            off.
          </p>
        )}
      </div>
    </>
  );
}

function LeaveFields({
  value,
  onChange,
}: {
  value: SectionValues['leave'];
  onChange: (next: SectionValues['leave']) => void;
}) {
  return (
    <>
      <label className="block text-body">
        <span className={labelText}>Paid days per month</span>
        <input
          type="number"
          min={0}
          max={31}
          step="0.5"
          value={value.paidLeavePerMonth}
          onChange={(event) => onChange({ paidLeavePerMonth: Number(event.target.value) })}
          className={`${field} tnum w-32`}
        />
      </label>
      <p className="mt-1.5 text-label text-ink3">
        Approved leave beyond this is unpaid. Zero means all leave is unpaid.
      </p>
    </>
  );
}

function OvertimeFields({
  value,
  onChange,
  fullDayMinutes,
}: {
  value: SectionValues['overtime'];
  onChange: (patch: Partial<SectionValues['overtime']>) => void;
  /** The full day these hours are measured against, for the warning below. */
  fullDayMinutes: number;
}) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Time
          label="A shift may run until"
          value={value.nightCutoff}
          onChange={(v) => onChange({ nightCutoff: v })}
          hint="Check out before this and it counts against the day the shift started."
        />
        <Duration
          label="Remind after"
          minutes={value.checkoutReminderMinutes}
          onChange={(v) => onChange({ checkoutReminderMinutes: v })}
          hint='Time past a full day before "still at work?" is sent. 0:00 turns it off.'
        />
      </div>

      <p className="mt-3 text-label text-ink3">
        Somebody still checked in when this passes has their day closed at a full day and earns
        no overtime, and you are asked whether they left at the usual time or worked on. Nobody
        loses a day for forgetting the button.
      </p>

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <Duration
          label="Overtime after"
          minutes={value.overtimeAfterMinutes}
          onChange={(v) => onChange({ overtimeAfterMinutes: v })}
          hint="Work longer than this and the extra is recorded as overtime."
        />
        <Duration
          label="Most per day"
          minutes={value.overtimeCapMinutes}
          onChange={(v) => onChange({ overtimeCapMinutes: v })}
          hint="The ceiling. A forgotten check-out can never bill more than this."
        />
      </div>

      <label className="mt-4 flex items-start gap-2 text-body">
        <input
          type="checkbox"
          checked={value.overtimeNeedsApproval}
          onChange={(event) => onChange({ overtimeNeedsApproval: event.target.checked })}
          className="mt-1"
        />
        <span>
          Overtime waits for me to approve it
          <span className="block text-label text-ink3">
            Off, extra hours count as soon as they are worked. On, they sit on the Attendance
            screen until you agree to them.
          </span>
        </span>
      </label>

      {value.overtimeAfterMinutes < fullDayMinutes && (
        <p role="status" className="mt-3 text-label text-warn">
          Overtime starts before a full day ends, so a normal day will record overtime.
        </p>
      )}
    </>
  );
}

/**
 * A length of time — ONE box, written the way a duration is written: `7:44`.
 *
 * IT WAS TWO BOXES, an hours spinner and a minutes spinner. That is more honest about the
 * units and worse to use: four number inputs across one card, each with its own stepper
 * arrows, and the eye has to work out which pairs belong together before it can read
 * either value. One box holds the whole answer.
 *
 * NOT A BARE MINUTE BOX, which is what the column holds and what the API takes. "A full
 * day is 8 hours" is the sentence an owner has in their head; asking them to type 480 —
 * and to work out that seven and three quarter hours is 465 — is arithmetic homework, and
 * it is how a value nobody meant ends up in the row.
 *
 * NOT `<input type="time">` either, tempting as it is beside the cutoffs above. Browsers
 * render that in the locale's clock format, which here is 12-hour: eight hours of work
 * would display as "08:00 AM". A duration has no meridiem.
 *
 * The parent still holds one number, so the PATCH body is unchanged.
 */
function Duration({
  label,
  minutes,
  onChange,
  hint,
}: {
  label: string;
  minutes: number;
  onChange: (minutes: number) => void;
  hint?: string;
}) {
  /*
   * The TEXT is the state while the box has focus, not the number.
   *
   * A field derived straight from `minutes` cannot be typed in: clearing it to start again
   * would re-render "0:00" into the box, and typing "7:4" on the way to "7:44" would be
   * rewritten as "7:04" under the cursor.
   */
  const [text, setText] = useState(() => formatWorkedHours(minutes));
  // Generated, not derived from the label: the same label is drawn once per group.
  const unitId = useId();

  /*
   * What we last handed upward. It is how an edit made HERE is told apart from one made
   * elsewhere — Discard changes, or a reload after saving — which is the only case where
   * the box should be overwritten from the outside.
   */
  const emitted = useRef(minutes);
  useEffect(() => {
    if (minutes !== emitted.current) {
      emitted.current = minutes;
      setText(formatWorkedHours(minutes));
    }
  }, [minutes]);

  const type = (next: string) => {
    setText(next);
    const parsed = parseWorkedHours(next);
    // Unparseable means "still typing", so the last good number stands. The blur below
    // is what settles it.
    if (parsed !== null) {
      emitted.current = parsed;
      onChange(parsed);
    }
  };

  return (
    <label className="block text-body">
      <span className={labelText}>{label}</span>
      <div className="relative">
        <input
          type="text"
          inputMode="numeric"
          value={text}
          onChange={(event) => type(event.target.value)}
          /*
           * Snapped back to canonical form on the way out, so "8" becomes "8:00" and
           * anything unparseable returns to the value that is actually saved rather than
           * sitting there looking accepted.
           */
          onBlur={() => setText(formatWorkedHours(emitted.current))}
          aria-describedby={unitId}
          className={`${field} tnum pr-16`}
        />
        {/* Inside the box rather than beside it: the unit belongs to the value, and a
            suffix outside would put a gap where the next field starts. */}
        <span
          id={unitId}
          className="pointer-events-none absolute inset-y-0 right-3 top-1.5 flex items-center font-mono text-label text-ink3"
        >
          hh:mm
        </span>
      </div>
      {hint && <span className="mt-1.5 block text-label text-ink3">{hint}</span>}
    </label>
  );
}

function Time({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
}) {
  return (
    <label className="block text-body">
      <span className={labelText}>{label}</span>
      <input
        type="time"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={`${field} tnum`}
      />
      {hint && <span className="mt-1.5 block text-label text-ink3">{hint}</span>}
    </label>
  );
}
