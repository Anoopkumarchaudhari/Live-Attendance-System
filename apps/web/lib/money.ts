/**
 * Money, as the console prints it.
 *
 * ITS OWN MODULE, with no imports, because the two places that need it are not alike:
 * screens import it through `useApi` as they always have, and pure helpers that are
 * tested under node (lib/ruleCards) import it from here. `useApi` reaches `lib/env`,
 * which validates the NEXT_PUBLIC_* variables the moment it is loaded, and a unit test
 * of a string formatter should not need a .env to run.
 *
 * The formatter is a module constant because its options never vary; a payroll month
 * renders hundreds of amounts per paint, and building one per call was the cost.
 */
const MONEY = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
});

export function formatMoney(value: string | null): string {
  // NULL means "not configured" and renders as an em dash — never as zero (§5.5).
  if (value === null) return '—';
  return MONEY.format(Number(value));
}
