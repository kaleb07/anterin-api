import { registerAs } from '@nestjs/config';
import { validateEnv } from './env.schema';

/**
 * Brevo Transactional Email API. `enabled=false` bila kredensial kosong (dev/test) —
 * email tidak dikirim (hanya dicatat tanpa isi). Di luar production, penerima dibatasi
 * `devAllowlist`.
 */
export const brevoConfig = registerAs('brevo', () => {
  const env = validateEnv(process.env);
  return {
    enabled: Boolean(env.BREVO_API_KEY),
    apiKey: env.BREVO_API_KEY ?? '',
    apiUrl: 'https://api.brevo.com/v3/smtp/email',
    sender: { email: env.BREVO_SENDER_EMAIL ?? '', name: env.BREVO_SENDER_NAME },
    webhookSecret: env.BREVO_WEBHOOK_SECRET ?? '',
    /** null = tanpa batasan (production). */
    devAllowlist:
      env.NODE_ENV === 'production'
        ? null
        : new Set(env.MAIL_DEV_ALLOWLIST.map((e) => e.toLowerCase())),
  };
});

export type BrevoConfig = ReturnType<typeof brevoConfig>;
