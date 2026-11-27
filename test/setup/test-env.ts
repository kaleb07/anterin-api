import { randomBytes } from 'node:crypto';

/** Env dasar untuk test (secret acak per run — tidak ada secret nyata di repo). */
export function baseTestEnv(): Record<string, string> {
  return {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    PORT: '0',
    // Semua request e2e dari IP yang sama; batas login/OTP per email tetap aktif.
    THROTTLE_PUBLIC_LIMIT: '10000',
    CORS_ORIGINS: 'http://localhost:5173',
    APP_WEB_URL: 'http://localhost:5173',
    JWT_ACCESS_SECRET: randomBytes(48).toString('base64url'),
    JWT_REFRESH_SECRET: randomBytes(48).toString('base64url'),
    OTP_HMAC_SECRET: randomBytes(48).toString('base64url'),
    ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    GOOGLE_MAPS_SERVER_KEY: '',
    // Cloudinary: kredensial palsu (Admin API diganti FakeCloudinary). Brevo kosong (MailCapture).
    CLOUDINARY_CLOUD_NAME: 'test-cloud',
    CLOUDINARY_API_KEY: '000000000000000',
    CLOUDINARY_API_SECRET: randomBytes(20).toString('hex'),
  };
}
