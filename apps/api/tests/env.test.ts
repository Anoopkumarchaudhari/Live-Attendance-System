/**
 * Phase 1 Definition of Done: "Booting with a missing env key exits 1 and names the key."
 *
 * loadEnv calls process.exit(1), so this spawns a real child process rather than
 * stubbing it — the thing being asserted is the exit code, and a stub cannot produce
 * one. It also catches the failure mode where a bad env key throws instead of
 * exiting, which looks like a crash loop in production.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const ROOT = join(__dirname, '..', '..', '..');

/** Parses the checked-in .env.example into a complete, valid-shaped env. */
function exampleEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of readFileSync(join(ROOT, '.env.example'), 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const rest = line.slice(eq + 1).trim();
    // Quoted values can carry a trailing comment, e.g. `="0"   # 0=Sun … 6=Sat`.
    const quoted = /^"([^"]*)"|^'([^']*)'/.exec(rest);
    const hash = rest.indexOf(' #');
    out[key] = quoted
      ? (quoted[1] ?? quoted[2] ?? '')
      : hash === -1
        ? rest
        : rest.slice(0, hash).trim();
  }
  // .env.example ships these blank on purpose — nobody should be able to boot with
  // the checked-in file as-is. Fill them so the baseline is genuinely valid.
  out.JWT_SECRET = 'j'.repeat(64);
  out.OTP_PEPPER = 'p'.repeat(32);
  out.FIELD_ENCRYPTION_KEY = 'a'.repeat(64);
  out.SMTP_HOST = 'localhost';
  out.S3_ENDPOINT = 'http://127.0.0.1:9000';
  out.S3_ACCESS_KEY_ID = 'x';
  out.S3_SECRET_ACCESS_KEY = 'x';
  out.DEV_CONSOLE_PASSWORD_HASH = 'x';
  out.DEV_CONSOLE_TOTP_SECRET = 'x';
  return out;
}

/** Runs loadEnv in a child process and reports how it exited. */
async function bootWith(env: Record<string, string>) {
  try {
    const { stdout } = await execFileAsync(
      process.execPath,
      ['--import', 'tsx', join(__dirname, 'fixtures', 'bootEnv.ts')],
      { env: { PATH: process.env.PATH ?? '', ...env }, cwd: join(__dirname, '..') },
    );
    return { code: 0, stdout, stderr: '' };
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return { code: err.code ?? -1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

describe('environment validation', () => {
  it('boots with a complete environment', async () => {
    const result = await bootWith(exampleEnv());
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
  });

  /**
   * THE COMBINATION NOTHING AT RUNTIME CAN DETECT: two API processes with no shared store.
   *
   * A process cannot see its siblings, so this can only be caught from the declared count.
   * Left to run, the rate limiter admits twice what it announces and a rules change reaches
   * only one instance — both silent, both discovered from their consequences. It is worth an
   * env test precisely because no other test can observe it.
   */
  it('refuses more than one API instance with no shared store', async () => {
    const env = exampleEnv();
    env.API_INSTANCES = '2';
    delete env.REDIS_URL;

    const result = await bootWith(env);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('API_INSTANCES');
    expect(result.stderr).toContain('REDIS_URL');
  });

  it('accepts more than one instance once a shared store is configured', async () => {
    const env = exampleEnv();
    env.API_INSTANCES = '2';
    // Not connected to here — loadEnv validates the shape, and the socket is opened later.
    env.REDIS_URL = 'redis+unix:///var/run/redis/redis-server.sock';

    const result = await bootWith(env);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
  });

  it('still boots a single instance with no Redis at all, which is the default', async () => {
    const env = exampleEnv();
    delete env.REDIS_URL;
    delete env.API_INSTANCES;

    const result = await bootWith(env);
    expect(result.code).toBe(0);
  });

  it('rejects a REDIS_URL that is not a redis URL', async () => {
    const env = exampleEnv();
    env.REDIS_URL = '/var/run/redis/redis-server.sock';

    const result = await bootWith(env);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('REDIS_URL');
  });

  it('exits 1 and names the key when one is missing', async () => {
    const env = exampleEnv();
    delete env.JWT_SECRET;

    const result = await bootWith(env);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('JWT_SECRET');
  });

  it('names every bad key at once, not just the first', async () => {
    const env = exampleEnv();
    delete env.DATABASE_URL;
    delete env.S3_BUCKET;
    env.API_PORT = 'not-a-port';

    const result = await bootWith(env);
    expect(result.code).toBe(1);
    for (const key of ['DATABASE_URL', 'S3_BUCKET', 'API_PORT']) {
      expect(result.stderr).toContain(key);
    }
  });

  it('rejects a JWT_SECRET that is present but too short', async () => {
    // The failure that matters. A 12-character secret satisfies "is set" and is the
    // reason the schema checks length rather than presence.
    const env = exampleEnv();
    env.JWT_SECRET = 'short-secret';

    const result = await bootWith(env);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('JWT_SECRET');
    expect(result.stderr).toContain('64');
  });

  it('never prints a secret value back in the error output', async () => {
    const env = exampleEnv();
    env.JWT_SECRET = 'this-particular-secret-must-not-be-echoed';
    env.API_PORT = 'not-a-port';

    const result = await bootWith(env);
    expect(result.code).toBe(1);
    expect(result.stderr).not.toContain('this-particular-secret-must-not-be-echoed');
  });
});
