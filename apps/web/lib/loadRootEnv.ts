import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The monorepo keeps one .env at the root; Next.js only looks inside its own app
 * directory and does not walk up. This reads the root file into process.env before
 * lib/env validates it, and before Next inlines NEXT_PUBLIC_* into the bundle.
 *
 * Imported first in next.config.ts — ES module side effects run in import order.
 *
 * A real dotenv parser is not needed here: the file is ours, its format is fixed by
 * .env.example, and pulling in a dependency to read KEY="value" would be more moving
 * parts than the problem has. Existing process.env values always win, so anything
 * set by the shell or the deployment platform is never clobbered.
 */
const ROOT_ENV = resolve(process.cwd(), '..', '..', '.env');

if (existsSync(ROOT_ENV)) {
  for (const rawLine of readFileSync(ROOT_ENV, 'utf8').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const eq = line.indexOf('=');
    if (eq === -1) continue;

    const key = line.slice(0, eq).trim();
    const rest = line.slice(eq + 1).trim();

    // A quoted value may still be followed by a comment:
    //   DEFAULT_WEEK_OFF_DAYS="0"     # 0=Sun … 6=Sat
    // Testing endsWith('"') to detect quoting misses that line and leaves the
    // quotes in the value, so match the opening quote and take what it closes.
    const quoted = /^"([^"]*)"|^'([^']*)'/.exec(rest);
    let value: string;
    if (quoted) {
      value = quoted[1] ?? quoted[2] ?? '';
    } else {
      const hash = rest.indexOf(' #');
      value = hash === -1 ? rest : rest.slice(0, hash).trim();
    }

    if (process.env[key] === undefined) process.env[key] = value;
  }
}
