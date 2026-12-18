import { z } from 'zod';

/**
 * Skema semua environment variable. Divalidasi saat boot — aplikasi menolak start
 * bila ada yang salah. Pesan error TIDAK pernah memuat nilai env (bisa berisi secret).
 */

const secret = (name: string) =>
  z.string({ error: `${name} wajib diisi` }).min(32, `${name} minimal 32 karakter`);

const bool = z
  .enum(['true', 'false', '1', '0'], { error: 'harus true/false' })
  .transform((v) => v === 'true' || v === '1');

const csv = z
  .string()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

const emptyToUndefined = (v: unknown) => (v === '' ? undefined : v);

/** String opsional; nilai kosong di .env dianggap tidak diisi. */
const optionalString = z.preprocess(emptyToUndefined, z.string().min(1).optional());

/** Kunci AES-256-GCM: base64 yang ter-decode tepat 32 byte. */
const aesKey = z
  .string({ error: 'ENCRYPTION_KEY wajib diisi' })
  .refine((v) => Buffer.from(v, 'base64').length === 32, {
    message: 'ENCRYPTION_KEY harus base64 dari 32 byte acak',
  });

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'host.docker.internal']);

function isLocalHost(url: string): boolean {
  return LOCAL_HOSTS.has(new URL(url).hostname);
}

function isPooledNeon(url: string): boolean {
  return new URL(url).hostname.split('.')[0]?.endsWith('-pooler') ?? false;
}

function isPostgresUrl(url: string): boolean {
  const p = new URL(url).protocol;
  return p === 'postgresql:' || p === 'postgres:';
}

function hasRequiredSsl(url: string): boolean {
  const mode = new URL(url).searchParams.get('sslmode');
  return mode === 'require' || mode === 'verify-ca' || mode === 'verify-full';
}

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    /** 0 = port acak (dipakai test). */
    PORT: z.coerce.number().int().min(0).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    /** Jumlah hop reverse proxy yang dipercaya (untuk IP klien & rate limit). 0 = tidak ada. */
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
    /** Rate limit global endpoint publik per IP per menit (task: 60). */
    THROTTLE_PUBLIC_LIMIT: z.coerce.number().int().min(1).max(100_000).default(60),
    /** Daftar origin FE yang diizinkan CORS, dipisah koma. */
    CORS_ORIGINS: csv,
    SWAGGER_ENABLED: bool.optional(),
    APP_WEB_URL: z.url({ error: 'APP_WEB_URL harus URL valid' }),

    /** Neon: connection string POOLED (host `-pooler`) untuk aplikasi. */
    DATABASE_URL: z.url({
      error: 'wajib diisi connection string POOLED Neon branch dev (Console → Connect)',
    }),
    /** Neon: connection string UNPOOLED, hanya dipakai Prisma CLI (migrate). Tidak dibutuhkan app. */
    DIRECT_URL: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.url({ error: 'DIRECT_URL harus URL postgres valid' }).optional(),
    ),
    /** Neon bisa scale-to-zero: koneksi pertama setelah idle bisa lambat. */
    DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(10_000),
    REDIS_URL: z.url({ error: 'REDIS_URL harus URL redis valid' }),

    JWT_ACCESS_SECRET: secret('JWT_ACCESS_SECRET'),
    JWT_REFRESH_SECRET: secret('JWT_REFRESH_SECRET'),
    JWT_ACCESS_TTL_SEC: z.coerce
      .number()
      .int()
      .positive()
      .default(15 * 60),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
    /**
     * SameSite cookie refresh token. `lax` (default) bila FE & API satu situs (mis. app.x.id + api.x.id);
     * `none` bila FE di situs lain (mis. FE localhost memakai API Render) — cookie jadi Partitioned dan
     * endpoint ber-cookie hanya menerima Origin dari CORS_ORIGINS.
     */
    REFRESH_COOKIE_SAMESITE: z.enum(['lax', 'none']).default('lax'),
    OTP_HMAC_SECRET: secret('OTP_HMAC_SECRET'),
    ENCRYPTION_KEY: aesKey,

    GOOGLE_MAPS_SERVER_KEY: z.string().default(''),

    // Cloudinary – gambar & dokumen. API secret HANYA di backend (untuk signature & Admin API).
    CLOUDINARY_CLOUD_NAME: optionalString,
    CLOUDINARY_API_KEY: optionalString,
    CLOUDINARY_API_SECRET: optionalString,
    /** Folder per environment: antarin/{dev|prod}/... agar data dev tidak tercampur. */
    CLOUDINARY_FOLDER_ENV: z.enum(['dev', 'prod']).default('dev'),

    // Brevo – email transaksional via REST API.
    BREVO_API_KEY: optionalString,
    /** Alamat saja, atau format `Nama <alamat>` (alamat diambil; nama dari BREVO_SENDER_NAME). */
    BREVO_SENDER_EMAIL: z.preprocess(
      (v) => {
        if (v === '') return undefined;
        const angle = typeof v === 'string' ? /<\s*([^<>\s]+)\s*>\s*$/.exec(v) : null;
        return angle ? angle[1] : v;
      },
      z.email({ error: 'BREVO_SENDER_EMAIL harus email valid' }).optional(),
    ),
    BREVO_SENDER_NAME: z.string().min(1).default('Antarin'),
    /** Secret untuk memvalidasi webhook Brevo (header/URL). */
    BREVO_WEBHOOK_SECRET: z.preprocess(
      emptyToUndefined,
      z.string().min(32, 'BREVO_WEBHOOK_SECRET minimal 32 karakter').optional(),
    ),
    /** Di luar production, email HANYA dikirim ke alamat di daftar ini (dipisah koma). */
    MAIL_DEV_ALLOWLIST: csv.pipe(
      z.array(z.email({ error: 'MAIL_DEV_ALLOWLIST berisi email tidak valid' })),
    ),

    // Firebase Cloud Messaging – push notification (Fase 9b). Service account HANYA di backend.
    FIREBASE_PROJECT_ID: optionalString,
    /** Service account JSON (base64). Kosong = push no-op (dev/test) tanpa crash. */
    FIREBASE_SERVICE_ACCOUNT_BASE64: optionalString,
    /** Matikan push global walau kredensial ada (mis. insiden). */
    PUSH_ENABLED: bool.default(true),
    /** Batas penerima satu gelombang tawaran rebutan (kurir terdekat, wilayah utama diprioritaskan). */
    OFFER_MAX_RECIPIENTS: z.coerce.number().int().min(1).max(200).default(20),
  })
  .superRefine((env, ctx) => {
    // Database SELALU Neon (dev: branch `dev`, test: branch `ci-*`) — tidak ada Postgres lokal.
    for (const key of ['DATABASE_URL', 'DIRECT_URL'] as const) {
      const url = env[key];
      if (!url) continue;
      const issue = (message: string) => ctx.addIssue({ code: 'custom', path: [key], message });
      if (!isPostgresUrl(url)) issue('harus URL postgresql://');
      else if (isLocalHost(url)) issue('database lokal tidak dipakai — gunakan Neon (branch dev)');
      else if (!hasRequiredSsl(url)) issue('wajib sslmode=require (atau verify-full)');
    }
    // App lewat PgBouncer Neon (pooled); DDL/migrate lewat koneksi langsung (unpooled).
    if (env.DATABASE_URL && isPostgresUrl(env.DATABASE_URL) && !isPooledNeon(env.DATABASE_URL)) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'harus connection string POOLED Neon (host berakhiran -pooler)',
      });
    }
    if (env.DIRECT_URL && isPostgresUrl(env.DIRECT_URL) && isPooledNeon(env.DIRECT_URL)) {
      ctx.addIssue({
        code: 'custom',
        path: ['DIRECT_URL'],
        message: 'harus connection string UNPOOLED Neon (tanpa -pooler)',
      });
    }

    // Kredensial integrasi: lengkap atau kosong semua (kosong = integrasi nonaktif di dev/test).
    const groups = {
      Cloudinary: ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'],
      Brevo: ['BREVO_API_KEY', 'BREVO_SENDER_EMAIL'],
    } as const;
    for (const [name, keys] of Object.entries(groups)) {
      const filled = keys.filter((k) => env[k] !== undefined);
      const required = env.NODE_ENV === 'production' || filled.length > 0;
      if (!required) continue;
      for (const k of keys) {
        if (env[k] === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [k],
            message:
              env.NODE_ENV === 'production'
                ? 'wajib diisi di production'
                : `wajib diisi (kredensial ${name} harus lengkap atau kosong semua)`,
          });
        }
      }
    }

    // Webhook Brevo harus bisa divalidasi begitu Brevo aktif.
    if (
      (env.NODE_ENV === 'production' || env.BREVO_API_KEY !== undefined) &&
      env.BREVO_WEBHOOK_SECRET === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['BREVO_WEBHOOK_SECRET'],
        message: 'wajib diisi saat Brevo aktif',
      });
    }

    // Firebase (push) opsional di semua environment, tapi kedua nilai harus lengkap atau kosong.
    {
      const fb = ['FIREBASE_PROJECT_ID', 'FIREBASE_SERVICE_ACCOUNT_BASE64'] as const;
      if (fb.some((k) => env[k] !== undefined)) {
        for (const k of fb) {
          if (env[k] === undefined) {
            ctx.addIssue({
              code: 'custom',
              path: [k],
              message: 'kredensial Firebase harus lengkap atau kosong semua',
            });
          }
        }
      }
    }

    // Folder Cloudinary mengikuti environment.
    const expectedFolder = env.NODE_ENV === 'production' ? 'prod' : 'dev';
    if (env.CLOUDINARY_FOLDER_ENV !== expectedFolder) {
      ctx.addIssue({
        code: 'custom',
        path: ['CLOUDINARY_FOLDER_ENV'],
        message: `harus "${expectedFolder}" untuk NODE_ENV=${env.NODE_ENV}`,
      });
    }

    // Di luar production, Brevo aktif → wajib allowlist agar tidak mengirim ke pengguna contoh.
    if (
      env.NODE_ENV !== 'production' &&
      env.BREVO_API_KEY !== undefined &&
      env.MAIL_DEV_ALLOWLIST.length === 0
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['MAIL_DEV_ALLOWLIST'],
        message: 'wajib diisi saat BREVO_API_KEY aktif di luar production',
      });
    }

    if (env.NODE_ENV !== 'production') return;
    if (env.CORS_ORIGINS.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ORIGINS'],
        message: 'wajib diisi di production',
      });
    }
    if (!env.GOOGLE_MAPS_SERVER_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['GOOGLE_MAPS_SERVER_KEY'],
        message: 'wajib diisi di production',
      });
    }
    if (env.SWAGGER_ENABLED) {
      ctx.addIssue({
        code: 'custom',
        path: ['SWAGGER_ENABLED'],
        message: 'Swagger tidak boleh aktif di production',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

export class EnvValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Konfigurasi env tidak valid:\n  - ${issues.join('\n  - ')}`);
    this.name = 'EnvValidationError';
  }
}

/**
 * Untuk `ConfigModule.forRoot({ validate })`: validasi, lalu kembalikan nilai MENTAH (string).
 * ConfigModule hanya menyalin nilai string/number/boolean ke `process.env`; bila yang
 * dikembalikan hasil parse (mis. `CORS_ORIGINS` → array), variabel itu hilang dari
 * `process.env` dan config namespace membacanya sebagai kosong.
 */
export function validateRawEnv(raw: Record<string, unknown>): Record<string, unknown> {
  validateEnv(raw);
  return raw;
}

/** Parse & validasi env. Hanya nama variabel + alasan yang dilaporkan, tidak pernah nilainya. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
    );
  }
  return result.data;
}
