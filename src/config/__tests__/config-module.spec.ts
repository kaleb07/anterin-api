import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { appConfig, type AppConfig } from '../app.config';
import { brevoConfig, type BrevoConfig } from '../brevo.config';
import { cloudinaryConfig, type CloudinaryConfig } from '../cloudinary.config';
import { validateRawEnv } from '../env.schema';

/**
 * Regresi: nilai yang di-parse menjadi array (CORS_ORIGINS, MAIL_DEV_ALLOWLIST) harus tetap
 * sampai ke config namespace saat dibaca dari file .env lewat ConfigModule (jalur `pnpm dev`).
 */
describe('ConfigModule + file .env', () => {
  const originalEnv = { ...process.env };
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'anterin-env-'));
    // Pastikan nilai hanya berasal dari file .env.
    for (const key of Object.keys(process.env)) {
      if (
        /^(NODE_ENV|CORS_|MAIL_|BREVO_|CLOUDINARY_|DATABASE_|DIRECT_|REDIS_|JWT_|OTP_|ENCRYPTION_|APP_)/.test(
          key,
        )
      ) {
        delete process.env[key];
      }
    }
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    rmSync(dir, { recursive: true, force: true });
  });

  it('CORS_ORIGINS & MAIL_DEV_ALLOWLIST dari .env terbaca sebagai daftar', async () => {
    const envFile = join(dir, '.env');
    writeFileSync(
      envFile,
      [
        'NODE_ENV=development',
        'APP_WEB_URL=http://localhost:5173',
        'CORS_ORIGINS=http://localhost:5173,https://fe.antarin.example',
        'DATABASE_URL=postgresql://u:p@ep-a-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require',
        'DIRECT_URL=postgresql://u:p@ep-a.ap-southeast-1.aws.neon.tech/neondb?sslmode=require',
        'REDIS_URL=redis://localhost:6379',
        `JWT_ACCESS_SECRET=${'a'.repeat(32)}`,
        `JWT_REFRESH_SECRET=${'b'.repeat(32)}`,
        `OTP_HMAC_SECRET=${'c'.repeat(32)}`,
        `ENCRYPTION_KEY=${randomBytes(32).toString('base64')}`,
        'CLOUDINARY_CLOUD_NAME=antarin',
        'CLOUDINARY_API_KEY=123',
        'CLOUDINARY_API_SECRET=secret',
        'BREVO_API_KEY=xkeysib-test',
        'BREVO_SENDER_EMAIL=no-reply@antarin.example',
        `BREVO_WEBHOOK_SECRET=${'w'.repeat(32)}`,
        'MAIL_DEV_ALLOWLIST=Saya@Contoh.id, tim@contoh.id',
      ].join('\n'),
    );

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          envFilePath: envFile,
          validate: validateRawEnv,
          load: [appConfig, cloudinaryConfig, brevoConfig],
        }),
      ],
    }).compile();

    const app = moduleRef.get<AppConfig>(appConfig.KEY);
    const brevo = moduleRef.get<BrevoConfig>(brevoConfig.KEY);
    const cloudinary = moduleRef.get<CloudinaryConfig>(cloudinaryConfig.KEY);

    expect(app.corsOrigins).toEqual(['http://localhost:5173', 'https://fe.antarin.example']);
    expect(brevo.enabled).toBe(true);
    expect(brevo.devAllowlist).toEqual(new Set(['saya@contoh.id', 'tim@contoh.id']));
    expect(cloudinary).toMatchObject({ enabled: true, rootFolder: 'antarin/dev' });
    await moduleRef.close();
  });
});
