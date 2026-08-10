/**
 * "No timezone literal anywhere outside companies.timezone. Grep for 'Asia/ in CI
 * and fail the build." — CLAUDE.md, Coding Conventions.
 *
 * ESLint enforces this across src/**, but it never sees SQL. A zone hardcoded in a
 * migration or an RLS policy is the more dangerous case: it is correct for every IST
 * customer and silently wrong for the first one who is not, and it shifts a whole
 * month by a day rather than raising anything.
 *
 * Run: node scripts/guard-timezone.mjs
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = process.cwd();

const IANA =
  /(?<![\w/])(Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)\/[A-Za-z0-9_+-]+/g;

const SCAN_EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs', '.cjs', '.sql'];

const SKIP_DIRS = new Set(['node_modules', '.next', '.git', 'dist', '.turbo', 'coverage']);

/**
 * The allowed places, and why each one is allowed:
 *
 *  - .env / .env.example        DEFAULT_TIMEZONE is the seed value for a new
 *                               company's companies.timezone column. It is the
 *                               single source the rule exists to protect.
 *  - env.ts                     Reads DEFAULT_TIMEZONE and nothing else.
 *  - constants.ts               Static reference data.
 *  - 0001_init.sql              Declares `companies.timezone ... DEFAULT`. This IS
 *                               companies.timezone.
 *  - scripts/guard-timezone.mjs This file — the pattern itself.
 *  - tests/**                   Fixtures pick a zone deliberately to prove that a
 *                               non-IST company is handled correctly.
 */
const ALLOWED = [
  /^\.env(\.example)?$/,
  /(^|[\\/])env\.ts$/,
  /(^|[\\/])constants\.ts$/,
  /(^|[\\/])0001_init\.sql$/,
  /(^|[\\/])guard-timezone\.mjs$/,
  /(^|[\\/])tests[\\/]/,
];

/**
 * Every file under `dir`, depth first.
 *
 * The return type is annotated because the function RECURSES: TypeScript cannot infer a
 * generator's type from a body that yields from itself, and without this it gives up
 * with an implicit `any` (TS7023) rather than guessing.
 *
 * @param {string} dir
 * @returns {Generator<string>}
 */
function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) yield* walk(full);
    else yield full;
  }
}

/** @type {{ file: string; line: number; zone: string }[]} */
const violations = [];

for (const file of walk(ROOT)) {
  const rel = relative(ROOT, file);
  if (!SCAN_EXTENSIONS.some((e) => rel.endsWith(e))) continue;
  if (ALLOWED.some((p) => p.test(rel))) continue;

  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    for (const match of line.matchAll(IANA)) {
      violations.push({ file: rel.split(sep).join('/'), line: i + 1, zone: match[0] });
    }
  });
}

if (violations.length === 0) {
  console.log('guard:timezone — no hardcoded timezone literals outside companies.timezone.');
  process.exit(0);
}

console.error(`\nHardcoded timezone literal(s) found — ${violations.length} occurrence(s):\n`);
for (const v of violations) {
  console.error(`  ${v.file}:${v.line}  ${v.zone}`);
}
console.error(
  `\nEvery local-date derivation must read companies.timezone and travel through` +
    `\napp.today. A literal here is correct for IST customers and silently wrong for` +
    `\nthe first one outside it.\n`,
);
process.exit(1);
