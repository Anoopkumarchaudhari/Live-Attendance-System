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
  SQLITE_PATH: required('SQLITE_PATH'),

  // Length floors are the whole point of validating these. A 12-character
  // JWT_SECRET passes `min(1)` and fails in the only way that matters.
  JWT_SECRET: z.string().min(64, 'JWT_SECRET must be at least 64 characters'),
  OTP_PEPPER: z.string().min(32, 'OTP_PEPPER must be at least 32 characters'),
  FIELD_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'FIELD_ENCRYPTION_KEY must be 64 hex characters (32 bytes)'),

  SMTP_HOST: required('SMTP_HOST'),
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

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (parsed.success) return parsed.data;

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
