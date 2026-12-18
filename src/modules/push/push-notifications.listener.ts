import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PUSH_REQUEST_EVENT, type PushRequestEvent } from '@/common/events/push-events';
import { NotificationPreferencesService } from './notification-preferences.service';
import { PUSH_RULES, deepLink, safePushData } from './push-templates';
import { PushService } from './push.service';
import { CRITICAL_PUSH_TTL_SEC } from './push.types';

/**
 * Setiap notifikasi in-app (PUSH_REQUEST_EVENT) dicocokkan ke aturan push terpusat (push-templates).
 * Type tak terdaftar dilewati; kategori nonaktif / jam sunyi menahan push non-kritis. Best-effort:
 * kegagalan tidak pernah memengaruhi pembuatan notifikasi in-app.
 */
@Injectable()
export class PushNotificationsListener {
  private readonly logger = new Logger(PushNotificationsListener.name);

  constructor(
    private readonly prefs: NotificationPreferencesService,
    private readonly push: PushService,
  ) {}

  @OnEvent(PUSH_REQUEST_EVENT)
  async onPushRequest(e: PushRequestEvent): Promise<void> {
    try {
      const rule = PUSH_RULES[e.type];
      if (!rule) return;
      const critical = rule.critical ?? false;
      if (!(await this.prefs.allows(e.userId, rule.category, critical))) return;

      const data = safePushData(e.data);
      const ref = data.id ?? data.orderId ?? data.code ?? '';
      await this.push.enqueue(
        [e.userId],
        {
          type: e.type,
          title: e.title,
          body: e.body,
          url: deepLink(e.type, e.data),
          data,
          urgent: critical,
          ...(critical && { ttlSeconds: CRITICAL_PUSH_TTL_SEC }),
        },
        { dedupeKey: `${e.userId}:${e.type}:${ref}` },
      );
    } catch (err) {
      this.logger.warn(`Push untuk ${e.type} gagal diproses: ${String(err)}`);
    }
  }
}
