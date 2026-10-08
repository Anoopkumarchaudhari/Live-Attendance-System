import { z } from 'zod';

/**
 * Boot-time env validation. Fails fast and names every missing key — a server that
 * starts without JWT_SECRET and discovers it at the first login is worse than one
 * that refuses to start.
 */

const required = (label: string) => z.string().min(1, `${label} must not be empty`);

/**
 * A PostgreSQL connection URI that `pg` can actually parse.
 *
 * Worth its own validator because the common failure is silent until boot and then
 * reports only "Invalid URL", with no hint at the cause. The cause is almost always a
 * password containing characters that are structural in a URL:
 *
 *   @  ends the userinfo section, so everything after it is read as the host
 *   #  starts a fragment, so the rest of the string is discarded
 *   /  ends the authority and starts the path
 *   ?  starts the query string
 *
 * Those must be percent-encoded. Catching it here names the problem and shows the
 * fix, rather than leaving someone to work backwards from a stack trace inside pg.
 */
const postgresUrl = (label: string) =>
  required(label).superRefine((value, ctx) => {
    try {
      const url = new URL(value);
      if (!/^postgres(ql)?:$/.test(url.protocol)) {
        ctx.addIssue({
          code: 'custom',
          message: `${label} must start with postgres:// or postgresql://`,
        });
      }
    } catch {
      const password = value.slice(value.indexOf(':', value.indexOf('//')) + 1, value.lastIndexOf('@'));
      const offenders = [...new Set([...password].filter((c) => '@#/?:'.includes(c)))];

      ctx.addIssue({
        code: 'custom',
        message:
          offenders.length > 0
            ? `${label} is not a parseable URL. The password appears to contain ${offenders
                .map((c) => `"${c}"`)
                .join(', ')}, which must be percent-encoded ` +
              `(@ -> %40, # -> %23, / -> %2F, ? -> %3F, : -> %3A). ` +
              `Encode the password only, not the whole URL.`
            : `${label} is not a parseable URL. Expected ` +
              `postgres://user:password@host:port/database, with any special ` +
              `characters in the password percent-encoded.`,
      });
    }
  });

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  WEB_ORIGIN: z.string().url(),

  /**
   * WHICH HOPS MAY REWRITE `req.ip` — and therefore which addresses the IP-keyed
   * controls actually see.
   *
   * NEVER `true`. That tells proxy-addr to trust every hop, which makes `req.ip` the
   * LEFTMOST entry of `X-Forwarded-For` — a header the client writes. Both documented
   * reverse proxies APPEND rather than overwrite (Caddy's `reverse_proxy`, nginx's
   * `$proxy_add_x_forwarded_for`), so a client-supplied value survives as the leftmost
   * entry and wins. Everything keyed by address then becomes a header the attacker
   * controls: every `byIp` rate limit, the developer console's allow-list, its per-address
   * lockout, and its session IP-binding.
   *
   * 'loopback' is the default because §11's deployment runs Caddy, Next and the API on
   * one box with the API on 127.0.0.1. proxy-addr walks the chain inward from the socket
   * while addresses are trusted and stops at the first that is not — so the real client
   * address that Caddy appended terminates the walk, and anything the client wrote sits
   * further out and is never reached. That holds whether or not the proxy also overwrites,
   * which is why this alone closes the hole.
   *
   * Set explicitly (a comma-separated list of addresses or CIDRs) when the API sits behind
   * a proxy on a non-loopback address — a Docker bridge, say. Getting it too NARROW makes
   * every caller look like the proxy and share one rate-limit bucket, which is visible and
   * annoying; too WIDE silently restores the bypass. Err narrow.
   */
  TRUST_PROXY: z.string().min(1).default('loopback'),

  DATABASE_URL: postgresUrl('DATABASE_URL'),
  MIGRATION_DATABASE_URL: postgresUrl('MIGRATION_DATABASE_URL'),
  PG_POOL_MAX: z.coerce.number().int().min(1).max(500).default(20),
  PG_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).default(10_000),

  /**
   * Where the LIVE CHANNEL listens (services/live.service.ts). OPTIONAL — blank means
   * DATABASE_URL, which is right for every deployment that talks to PostgreSQL directly.
   *
   * IT EXISTS FOR THE DAY SOMEBODY ADDS PGBOUNCER, which the deployment guide recommends
   * once connections get tight. In transaction mode a pooler hands the server connection
   * to another client after every transaction, and LISTEN is a property of the session:
   * the registration is silently lost, no error is raised anywhere, and the consoles
   * simply stop updating by themselves and fall back to their one-minute poll. Nothing
   * about that failure looks like a failure.
   *
   * So when DATABASE_URL is pointed at the pooler, this is pointed at PostgreSQL itself.
   * It is ONE connection per API process, held open and idle, so it costs the database
   * nothing a pooler would have saved. Publishing goes through the ordinary pool either
   * way — NOTIFY is a plain statement and passes through a pooler untouched.
   */
  LIVE_DATABASE_URL: z
    .string()
    .default('')
    .refine((value) => {
      if (value === '') return true;
      try {
        return /^postgres(ql)?:$/.test(new URL(value).protocol);
      } catch {
        return false;
      }
    }, 'LIVE_DATABASE_URL must be blank, or a postgres:// URL like DATABASE_URL'),
  SQLITE_PATH: required('SQLITE_PATH'),

  /**
   * Redis, and it is OPTIONAL — absent means "one API process", which is what this
   * deployment has been since it existed.
   *
   * WHAT IT IS FOR, precisely: running MORE THAN ONE API instance. Two processes each
   * keep their own rate-limit counters and their own rules cache, so without a shared
   * store the login limiter admits double what it says, and a rules change made on one
   * instance is invisible to the other until a five-minute TTL expires — with punches
   * derived against the old rules in between. `rateLimit.plugin.ts` has said as much
   * since it was written: "A second API instance would need a shared store, and that is
   * the moment to add one, not before."
   *
   * UNSET IS A SUPPORTED MODE, not a degraded one. With a single process the in-process
   * stores are exactly correct and cost nothing, so a dev machine and the existing
   * single-instance VPS keep working untouched. `assertSingleInstance` at boot is what
   * stops the dangerous middle case: more than one instance with this unset.
   *
   * A UNIX SOCKET is the expected form on a single box —
   * `redis+unix:///var/run/redis/redis-server.sock` — because it never touches the
   * network stack and so cannot be reached from off the machine at all. A
   * `redis://127.0.0.1:6379` URL is accepted for setups that need TCP.
   */
  REDIS_URL: z
    .string()
    .refine(
      (value) => /^(redis|rediss|redis\+unix|unix):\/\//.test(value),
      'Expected redis://, rediss://, or redis+unix:///path/to/socket',
    )
    .optional(),

  /**
   * How many API processes are behind the load balancer.
   *
   * DECLARED RATHER THAN DETECTED, because a process cannot see its siblings — and the
   * failure this guards is silent: two instances with no Redis produce a rate limiter
   * that admits twice what it promises and caches that disagree, with nothing in any log
   * to say so. Stating the number lets the boot check refuse that combination outright
   * instead of leaving it to be discovered from a security incident.
   */
  /**
   * Where to shout when the server throws.
   *
   * BLANK MEANS OFF, and blank is the default — the same shape `VAPID_SUBJECT` uses
   * below, and for the same reason: a key that is present and empty in a .env is how
   * "not configured" is actually written, so the schema has to accept it rather than
   * refuse to boot over a variable nobody is using. Checked in one place (the alerter's
   * construction in server.ts) rather than at every call site.
   *
   * A malformed value is still refused at boot, named: a webhook that silently never
   * fires is indistinguishable from a server that never breaks.
   *
   * See alert.service.ts for what deliberately does NOT cross it.
   */
  ALERT_WEBHOOK_URL: z
    .string()
    .refine(
      (value) => value === '' || /^https?:\/\//.test(value),
      'Expected an http(s) webhook URL, or blank to turn alerting off',
    )
    .default(''),

  API_INSTANCES: z.coerce.number().int().min(1).max(32).default(1),

  // Length floors are the whole point of validating these. A 12-character
  // JWT_SECRET passes `min(1)` and fails in the only way that matters.
  JWT_SECRET: z.string().min(64, 'JWT_SECRET must be at least 64 characters'),
  OTP_PEPPER: z.string().min(32, 'OTP_PEPPER must be at least 32 characters'),
  FIELD_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'FIELD_ENCRYPTION_KEY must be 64 hex characters (32 bytes)'),

  /**
   * A HOSTNAME, checked as one — `required()` alone let a broken value boot.
   *
   * An unterminated quote in .env swallows the following line, so this arrived as
   * `"smtp.gmail.com
SMTP_PORT="` and passed validation happily. Nothing failed until
   * the first sign-in, which died in DNS with `queryA EBADNAME` — an error naming a
   * hostname nobody typed, hours away from the file that caused it.
   */
  SMTP_HOST: required('SMTP_HOST').refine(
    (value) => !/\s/.test(value),
    'Expected a hostname such as smtp.gmail.com, with no spaces or line breaks.',
  ),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: z.stringbool().default(false),
  SMTP_USER: z.string().default(''),
  SMTP_PASSWORD: z.string().default(''),
  SMTP_FROM: required('SMTP_FROM'),

  /**
   * WEB PUSH — the keypair the browser vendors' push services verify a send against.
   *
   * OPTIONAL, AND THE ONLY OPTIONAL CREDENTIAL IN THIS FILE. Every other secret here is
   * load-bearing: an API with no JWT_SECRET cannot authenticate anybody, so refusing to
   * boot is the correct response. Push is an ENHANCEMENT over surfaces that already
   * exist — the requests badge, the notices bell, the approval email — and a deployment
   * that has not generated a keypair yet must keep running exactly as it did before this
   * feature was added, not fall over on restart.
   *
   * So blank means OFF, checked in one place (createPush) rather than at forty call
   * sites, and every notify() becomes a logged no-op.
   *
   * Generate with:  npx web-push generate-vapid-keys
   *
   * ROTATING THEM INVALIDATES EVERY EXISTING SUBSCRIPTION. A subscription is bound to
   * the public key it was created with, so the push service answers 403 for sends signed
   * by a new one — which the sender treats as dead and prunes, and every device has to
   * subscribe again. There is no migration path; that is the protocol, not a limitation
   * here.
   */
  VAPID_PUBLIC_KEY: z.string().default(''),
  VAPID_PRIVATE_KEY: z.string().default(''),
  /**
   * Who to contact about a misbehaving sender — required by the VAPID spec to be a
   * `mailto:` or `https:` URL. A push service may throttle or block a sender it cannot
   * reach, so this is not decoration.
   */
  VAPID_SUBJECT: z
    .string()
    .default('')
    .refine(
      (value) => value === '' || /^(mailto:|https:\/\/)/.test(value),
      'VAPID_SUBJECT must be a mailto: address or an https:// URL',
    ),

  DEV_CONSOLE_PATH: z.string().min(16, 'DEV_CONSOLE_PATH should be at least 16 characters'),
  DEV_CONSOLE_USERNAME: required('DEV_CONSOLE_USERNAME'),
  DEV_CONSOLE_PASSWORD_HASH: required('DEV_CONSOLE_PASSWORD_HASH'),
  DEV_CONSOLE_TOTP_SECRET: required('DEV_CONSOLE_TOTP_SECRET'),
  DEV_CONSOLE_IP_ALLOWLIST: z.string().default(''),
  DEV_CONSOLE_DATABASE_URL: postgresUrl('DEV_CONSOLE_DATABASE_URL'),

  S3_ENDPOINT: required('S3_ENDPOINT'),
  S3_BUCKET: required('S3_BUCKET'),
  S3_ACCESS_KEY_ID: required('S3_ACCESS_KEY_ID'),
  S3_SECRET_ACCESS_KEY: required('S3_SECRET_ACCESS_KEY'),
  S3_REGION: z.string().default('auto'),
  PHOTO_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  PHOTO_MAX_DIMENSION: z.coerce.number().int().min(100).max(4000).default(400),
  PHOTO_JPEG_QUALITY: z.coerce.number().int().min(1).max(100).default(72),

  DEFAULT_ORG_SIZE: z.coerce.number().int().positive().default(5),
  DEFAULT_HALF_DAY_AFTER: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default('09:15'),
  DEFAULT_ABSENT_AFTER: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default('13:00'),
  // 10 m as specified. Safe only because DEFAULT_GEOFENCE_STRICT is false: an
  // out-of-fence punch is recorded and flagged, never refused, so GPS drift of the
  // same order as the radius cannot stop somebody starting work.
  DEFAULT_GEOFENCE_RADIUS_M: z.coerce.number().int().min(10).max(5000).default(10),
  DEFAULT_GEOFENCE_STRICT: z.stringbool().default(false),
  // '0,6' — Sunday and Saturday off, i.e. a Monday–Friday working week.
  DEFAULT_WEEK_OFF_DAYS: z
    .string()
    .default('0,6')
    .transform((s) =>
      s
        .split(',')
        .map((d) => d.trim())
        .filter(Boolean)
        .map(Number),
    )
    .refine((days) => days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6), {
      message: 'DEFAULT_WEEK_OFF_DAYS must be comma-separated integers 0-6 (0=Sun)',
    }),
  DEFAULT_PF_PERCENT: z.coerce.number().min(0).max(100).default(0),
  DEFAULT_ALLOWANCE: z.coerce.number().min(0).default(0),
  DEFAULT_PAID_LEAVE_PER_MONTH: z.coerce.number().min(0).max(31).default(0),
  DEFAULT_EMPLOYEE_ID_PREFIX: z.string().regex(/^[A-Z]{2,5}$/).default('EMP'),
  DEFAULT_EMPLOYEE_ID_START: z.coerce.number().int().min(1).default(1000),
  /**
   * The ONLY place a timezone literal is allowed. Every other zone in the system
   * comes from companies.timezone, which is seeded from this at provisioning.
   */
  DEFAULT_TIMEZONE: z.string().min(3).default('Asia/Kolkata'),

  SYNC_INTERVAL_SECONDS: z.coerce.number().int().min(5).max(3600).default(30),
});

export type Env = z.infer<typeof EnvSchema>;

/**
 * THE ONE COMBINATION THAT IS SILENTLY WRONG: more than one API instance, no shared store.
 *
 * Checked here rather than in server.ts because it is a fact about the ENVIRONMENT, not
 * about one entry point — the sync worker and the scripts load this file too, and a
 * configuration this broken should stop all of them rather than whichever happens to boot
 * first.
 *
 * It fails CLOSED, and it has to. Nothing at runtime can see a sibling process, and nothing
 * about the broken state looks broken: the rate limiter simply admits `API_INSTANCES` times
 * what it announces — a five-attempt login ceiling becomes ten behind a round-robin — and a
 * rules change reaches only the instance that took it, leaving the others deriving real
 * attendance against superseded rules until a five-minute TTL expires. Both are found from
 * their consequences or not at all. Refusing to start is loud; neither of those is.
 */
/**
 * VALUES THAT CONTAIN A LINE BREAK — almost always an unterminated quote.
 *
 * `--env-file` supports multi-line quoted values, so one missing closing quote silently
 * absorbs every following line up to the next quote it finds:
 *
 *     SMTP_HOST="smtp.gmail.com      <- opened, never closed
 *     SMTP_PORT="587"                <- this quote closes SMTP_HOST
 *
 * leaving SMTP_HOST as "smtp.gmail.com
SMTP_PORT=" and SMTP_PORT never set at all. Every
 * schema here accepts a string, so it boots — and fails much later, somewhere that names
 * neither the key nor the file. This one cost a production sign-in outage and a DNS error
 * about a hostname nobody had typed.
 *
 * No key in this schema has a legitimate line break, so any of them is this mistake. The
 * message names the KEY and the CAUSE, because the value itself is often a secret and
 * printing it back is exactly what the redaction elsewhere exists to prevent.
 */
function multilineValueProblems(source: NodeJS.ProcessEnv): string[] {
  return Object.keys(EnvSchema.shape)
    .filter((key) => /[\r\n]/.test(source[key] ?? ''))
    .map(
      (key) =>
        `${key}: the value contains a line break. This is almost always a missing ` +
        `closing quote on the ${key}= line in .env, which swallows the line below it.`,
    );
}

function instanceStoreProblem(env: Env): string | null {
  if (env.API_INSTANCES === 1 || env.REDIS_URL) return null;
  return (
    `API_INSTANCES is ${env.API_INSTANCES} but REDIS_URL is not set. ` +
    'Each API process keeps its own rate-limit counters and its own rules cache, so the ' +
    `login limit would admit ${env.API_INSTANCES}x what it promises and a rules change ` +
    'would reach only one instance. Set REDIS_URL, or set API_INSTANCES=1.'
  );
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  /*
   * BEFORE the schema, because a swallowed line produces two symptoms at once — a
   * corrupted value AND a key that is silently missing — and the schema would report the
   * second while saying nothing about the first. Naming the real mistake beats naming
   * whichever key happened to fall off the end.
   */
  const multiline = multilineValueProblems(source);
  if (multiline.length > 0) {
    process.stderr.write(
      `\nEnvironment validation failed (${multiline.length} problem${multiline.length === 1 ? '' : 's'}):\n` +
        `${multiline.map((line) => `  ${line}`).join('\n')}\n\n`,
    );
    process.exit(1);
  }

  const parsed = EnvSchema.safeParse(source);
  if (parsed.success) {
    const problem = instanceStoreProblem(parsed.data);
    if (!problem) return parsed.data;

    process.stderr.write(`
Environment validation failed (1 problem):
  ${problem}

`);
    process.exit(1);
  }

  // Name the keys. "Invalid environment" without a key list means a developer
  // bisects a 40-key file by hand.
  const lines = parsed.error.issues.map((issue) => {
    const key = issue.path.join('.') || '(root)';
    return `  ${key}: ${issue.message}`;
  });
  process.stderr.write(
    `\nEnvironment validation failed (${lines.length} problem${lines.length === 1 ? '' : 's'}):\n` +
      `${lines.join('\n')}\n\nSee .env.example for the full key list.\n\n`,
  );
  process.exit(1);
}

export function redact(env: Env): Record<string, unknown> {
  const SECRET = /SECRET|PASSWORD|KEY|PEPPER|DATABASE_URL|HASH/;
  return Object.fromEntries(
    Object.entries(env).map(([k, v]) => [k, SECRET.test(k) ? '[redacted]' : v]),
  );
}
