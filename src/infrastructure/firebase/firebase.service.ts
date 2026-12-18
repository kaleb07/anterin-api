import { Inject, Injectable, Logger } from '@nestjs/common';
import { type App, cert, getApps, initializeApp } from 'firebase-admin/app';
import { type Messaging, getMessaging } from 'firebase-admin/messaging';
import { type PushConfig, pushConfig } from '@/config/push.config';

/** Nama app khusus agar tidak bentrok dengan default app lain & aman saat modul dibuat ulang (test). */
const APP_NAME = 'antarin-push';

/**
 * Pembungkus Firebase Admin untuk push (FCM). Diinit dari service account (base64) di env; bila
 * kredensial kosong / PUSH_ENABLED=false / parsing gagal → `messaging` null dan PushService no-op.
 * Nilai service account TIDAK pernah di-log.
 */
@Injectable()
export class FirebaseService {
  private readonly logger = new Logger(FirebaseService.name);
  readonly messaging: Messaging | null = null;

  constructor(@Inject(pushConfig.KEY) cfg: PushConfig) {
    if (!cfg.enabled) {
      this.logger.log(
        'Push nonaktif (kredensial Firebase kosong atau PUSH_ENABLED=false) — no-op.',
      );
      return;
    }
    try {
      const json = Buffer.from(cfg.serviceAccountBase64, 'base64').toString('utf8');
      const credential = cert(JSON.parse(json) as Record<string, unknown>);
      const existing = getApps().find((a: App) => a.name === APP_NAME);
      const app = existing ?? initializeApp({ credential, projectId: cfg.projectId }, APP_NAME);
      this.messaging = getMessaging(app);
      this.logger.log('Firebase Admin siap untuk push (FCM).');
    } catch (err) {
      // Jangan crash aplikasi karena push; cukup nonaktifkan.
      this.logger.error(`Inisialisasi Firebase Admin gagal — push dinonaktifkan: ${String(err)}`);
    }
  }

  get enabled(): boolean {
    return this.messaging !== null;
  }
}
