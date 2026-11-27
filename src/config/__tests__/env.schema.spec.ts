import { randomBytes } from 'node:crypto';
import { EnvValidationError, validateEnv } from '../env.schema';

const validEnv = (): Record<string, string> => ({
  NODE_ENV: 'development',
  APP_WEB_URL: 'http://localhost:5173',
  CORS_ORIGINS: 'http://localhost:5173, https://antarin.example',
  DATABASE_URL:
    'postgresql://app_dev:pw@ep-dev-123-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require',
  DIRECT_URL:
    'postgresql://migrator:pw@ep-dev-123.ap-southeast-1.aws.neon.tech/neondb?sslmode=require',
  REDIS_URL: 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  OTP_HMAC_SECRET: 'c'.repeat(32),
  ENCRYPTION_KEY: randomBytes(32).toString('base64'),
});

function issuesOf(env: Record<string, string>): string[] {
  try {
    validateEnv(env);
  } catch (e) {
    if (e instanceof EnvValidationError) return e.issues;
    throw e;
  }
  return [];
}

describe('validateEnv', () => {
  it('menerima env valid dan menerapkan default + transformasi', () => {
    const env = validateEnv(validEnv());
    expect(env.PORT).toBe(3000);
    expect(env.JWT_ACCESS_TTL_SEC).toBe(900);
    expect(env.CORS_ORIGINS).toEqual(['http://localhost:5173', 'https://antarin.example']);
    expect(env.CLOUDINARY_FOLDER_ENV).toBe('dev');
    expect(env.MAIL_DEV_ALLOWLIST).toEqual([]);
  });

  it('menolak secret yang terlalu pendek tanpa mencetak nilainya', () => {
    const short = 'pendek-rahasia';
    const issues = issuesOf({ ...validEnv(), JWT_ACCESS_SECRET: short });
    expect(issues).toEqual([expect.stringContaining('JWT_ACCESS_SECRET')]);
    expect(issues.join()).not.toContain(short);
  });

  it('menolak secret yang hilang', () => {
    const env = validEnv();
    delete env.OTP_HMAC_SECRET;
    expect(issuesOf(env)).toEqual([expect.stringContaining('OTP_HMAC_SECRET')]);
  });

  it('ENCRYPTION_KEY harus 32 byte', () => {
    const issues = issuesOf({ ...validEnv(), ENCRYPTION_KEY: randomBytes(16).toString('base64') });
    expect(issues).toEqual([expect.stringContaining('ENCRYPTION_KEY')]);
  });

  it('production mewajibkan CORS_ORIGINS & GOOGLE_MAPS_SERVER_KEY dan melarang Swagger', () => {
    const issues = issuesOf({
      ...validEnv(),
      NODE_ENV: 'production',
      CORS_ORIGINS: '',
      SWAGGER_ENABLED: 'true',
    });
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.stringContaining('CORS_ORIGINS'),
        expect.stringContaining('GOOGLE_MAPS_SERVER_KEY'),
        expect.stringContaining('SWAGGER_ENABLED'),
        expect.stringContaining('CLOUDINARY_API_SECRET'),
        expect.stringContaining('BREVO_API_KEY'),
        expect.stringContaining('BREVO_WEBHOOK_SECRET'),
        expect.stringMatching(/^CLOUDINARY_FOLDER_ENV: harus "prod"/),
      ]),
    );
  });

  describe('Cloudinary & Brevo', () => {
    const cloudinary = {
      CLOUDINARY_CLOUD_NAME: 'antarin',
      CLOUDINARY_API_KEY: '123456789012345',
      CLOUDINARY_API_SECRET: 'cld-secret-value',
    };
    const brevo = {
      BREVO_API_KEY: 'xkeysib-abc',
      BREVO_SENDER_EMAIL: 'no-reply@antarin.example',
      BREVO_WEBHOOK_SECRET: 'w'.repeat(32),
      MAIL_DEV_ALLOWLIST: 'saya@contoh.id, tim@contoh.id',
    };

    it('dev: boleh kosong semua (integrasi nonaktif); string kosong dianggap tidak diisi', () => {
      expect(
        issuesOf({
          ...validEnv(),
          CLOUDINARY_CLOUD_NAME: '',
          CLOUDINARY_API_KEY: '',
          CLOUDINARY_API_SECRET: '',
          BREVO_API_KEY: '',
          BREVO_SENDER_EMAIL: '',
          BREVO_WEBHOOK_SECRET: '',
          MAIL_DEV_ALLOWLIST: '',
        }),
      ).toEqual([]);
    });

    it('dev: kredensial lengkap diterima, allowlist di-parse', () => {
      const env = validateEnv({ ...validEnv(), ...cloudinary, ...brevo });
      expect(env.MAIL_DEV_ALLOWLIST).toEqual(['saya@contoh.id', 'tim@contoh.id']);
    });

    it('menolak kredensial Cloudinary yang setengah terisi tanpa mencetak nilainya', () => {
      const issues = issuesOf({ ...validEnv(), CLOUDINARY_API_SECRET: 'cld-secret-value' });
      expect(issues).toEqual([
        expect.stringContaining('CLOUDINARY_CLOUD_NAME'),
        expect.stringContaining('CLOUDINARY_API_KEY'),
      ]);
      expect(issues.join()).not.toContain('cld-secret-value');
    });

    it('Brevo aktif di luar production wajib MAIL_DEV_ALLOWLIST & webhook secret', () => {
      const issues = issuesOf({
        ...validEnv(),
        BREVO_API_KEY: brevo.BREVO_API_KEY,
        BREVO_SENDER_EMAIL: brevo.BREVO_SENDER_EMAIL,
      });
      expect(issues).toEqual(
        expect.arrayContaining([
          expect.stringContaining('BREVO_WEBHOOK_SECRET'),
          expect.stringContaining('MAIL_DEV_ALLOWLIST'),
        ]),
      );
    });

    it('BREVO_SENDER_EMAIL format "Nama <email>" → alamat saja', () => {
      const env = validateEnv({
        ...validEnv(),
        ...cloudinary,
        ...brevo,
        BREVO_SENDER_EMAIL: 'Antarin <no-reply@antarin.example>',
      });
      expect(env.BREVO_SENDER_EMAIL).toBe('no-reply@antarin.example');
    });

    it('webhook secret saja (dibuat setup:env) tidak mengaktifkan aturan Brevo', () => {
      expect(issuesOf({ ...validEnv(), BREVO_WEBHOOK_SECRET: 'w'.repeat(32) })).toEqual([]);
    });

    it.each([
      ['BREVO_SENDER_EMAIL', 'bukan-email'],
      ['MAIL_DEV_ALLOWLIST', 'saya@contoh.id, salah'],
      ['BREVO_WEBHOOK_SECRET', 'pendek'],
    ])('menolak %s tidak valid', (key, value) => {
      const issues = issuesOf({ ...validEnv(), ...cloudinary, ...brevo, [key]: value });
      expect(issues.some((i) => i.startsWith(key))).toBe(true);
    });

    it('CLOUDINARY_FOLDER_ENV=prod ditolak di development', () => {
      expect(issuesOf({ ...validEnv(), CLOUDINARY_FOLDER_ENV: 'prod' })).toEqual([
        expect.stringMatching(/^CLOUDINARY_FOLDER_ENV: harus "dev"/),
      ]);
    });
  });

  describe('koneksi database (Neon)', () => {
    const neonPooled = 'postgresql://app_dev:pw@ep-x-pooler.ap-southeast-1.aws.neon.tech/neondb';
    const neonDirect = 'postgresql://migrator:pw@ep-x.ap-southeast-1.aws.neon.tech/neondb';

    it('menerima host Neon dengan sslmode=require', () => {
      const env = validateEnv({
        ...validEnv(),
        DATABASE_URL: `${neonPooled}?sslmode=require`,
        DIRECT_URL: `${neonDirect}?sslmode=require&channel_binding=require`,
      });
      expect(env.DB_CONNECT_TIMEOUT_MS).toBe(10_000);
    });

    it.each(['', '?sslmode=disable', '?sslmode=prefer'])(
      'menolak koneksi tanpa TLS wajib (%s)',
      (query) => {
        const issues = issuesOf({
          ...validEnv(),
          DATABASE_URL: `${neonPooled}${query}`,
          DIRECT_URL: `${neonDirect}${query}`,
        });
        expect(issues).toEqual([
          expect.stringContaining('DATABASE_URL'),
          expect.stringContaining('DIRECT_URL'),
        ]);
        expect(issues.join()).not.toContain('pw@');
      },
    );

    it.each([
      'postgresql://u:p@localhost:5432/db?sslmode=require',
      'postgresql://u:p@127.0.0.1:5433/db',
      'postgres://u:p@host.docker.internal/db?sslmode=require',
    ])('menolak database lokal: %s', (url) => {
      expect(issuesOf({ ...validEnv(), DATABASE_URL: url })).toEqual([
        expect.stringMatching(/^DATABASE_URL: database lokal tidak dipakai/),
        expect.stringContaining('POOLED'),
      ]);
    });

    it('DATABASE_URL harus pooled, DIRECT_URL harus unpooled', () => {
      const issues = issuesOf({
        ...validEnv(),
        DATABASE_URL: `${neonDirect}?sslmode=require`,
        DIRECT_URL: `${neonPooled}?sslmode=require`,
      });
      expect(issues).toEqual([
        expect.stringMatching(/^DATABASE_URL: .*POOLED/),
        expect.stringMatching(/^DIRECT_URL: .*UNPOOLED/),
      ]);
    });

    it('menolak skema URL selain postgresql://', () => {
      expect(issuesOf({ ...validEnv(), DATABASE_URL: 'mysql://u:p@db.example/x' })).toEqual([
        expect.stringContaining('postgresql://'),
      ]);
    });
  });
});
