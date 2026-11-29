import { registerAs } from '@nestjs/config';
import { validateEnv } from './env.schema';

export const authConfig = registerAs('auth', () => {
  const env = validateEnv(process.env);
  return {
    accessSecret: env.JWT_ACCESS_SECRET,
    refreshSecret: env.JWT_REFRESH_SECRET,
    accessTtlSec: env.JWT_ACCESS_TTL_SEC,
    refreshTtlDays: env.REFRESH_TOKEN_TTL_DAYS,
    refreshCookieSameSite: env.REFRESH_COOKIE_SAMESITE,
    otpHmacSecret: env.OTP_HMAC_SECRET,
    encryptionKey: Buffer.from(env.ENCRYPTION_KEY, 'base64'),
  };
});

export type AuthConfig = ReturnType<typeof authConfig>;
