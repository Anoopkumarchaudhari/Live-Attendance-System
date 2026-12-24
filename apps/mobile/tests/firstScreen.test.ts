import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

/** 1.0.9 opened "Join your company" for anyone signed out: the router chose, not the app. */
it('names the screen to open for every session state', () => {
  const layout = readFileSync(join(__dirname, '../app/_layout.tsx'), 'utf8');
  const guards = layout.match(/<Stack\.Protected [^>]*>/g) ?? [];
  expect(guards).toHaveLength(3);
  for (const guard of guards) expect(guard).toContain('redirectTo={home}');
  expect(layout).toContain("!signedIn ? 'sign-in' : approved ? '(tabs)' : 'pending'");
});
