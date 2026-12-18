import { registerAs } from '@nestjs/config';
import { validateEnv } from './env.schema';

/**
 * Firebase Cloud Messaging – push notification (Fase 9b). `enabled=false` bila kredensial kosong
 * (dev/test) atau `PUSH_ENABLED=false` → PushService no-op (hanya log), tidak pernah crash.
 * `serviceAccountBase64` di-decode & diinit oleh FirebaseService; nilainya tidak pernah di-log.
 */
export const pushConfig = registerAs('push', () => {
  const env = validateEnv(process.env);
  const hasCredentials = Boolean(env.FIREBASE_PROJECT_ID && env.FIREBASE_SERVICE_ACCOUNT_BASE64);
  return {
    enabled: env.PUSH_ENABLED && hasCredentials,
    projectId: env.FIREBASE_PROJECT_ID ?? '',
    serviceAccountBase64: env.FIREBASE_SERVICE_ACCOUNT_BASE64 ?? '',
    /** Batas penerima satu gelombang tawaran rebutan. */
    offerMaxRecipients: env.OFFER_MAX_RECIPIENTS,
  };
});

export type PushConfig = ReturnType<typeof pushConfig>;
