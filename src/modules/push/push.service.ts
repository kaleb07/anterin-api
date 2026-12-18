import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { MulticastMessage } from 'firebase-admin/messaging';
import type { Redis } from 'ioredis';
import { type AppConfig, appConfig } from '@/config/app.config';
import { FirebaseService } from '@/infrastructure/firebase/firebase.service';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';
import { JobPriority, QueueName } from '@/infrastructure/queue/queue.constants';
import { PushDevicesService } from './push-devices.service';
import { DEDUPE_TTL_SEC, PUSH_JOB, type PushJobData, type PushPayload } from './push.types';

/** Token yang membuat FCM menolak kiriman secara permanen → perangkatnya dicabut. */
const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-argument',
  'messaging/invalid-registration-token',
]);

const FCM_CHUNK = 500;

/**
 * Pengiriman push (FCM). Antre lewat BullMQ `push` (best-effort — kegagalan push tidak pernah
 * menggagalkan transaksi pemicunya). Token tidak valid dicabut otomatis.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);

  constructor(
    @InjectQueue(QueueName.PUSH) private readonly queue: Queue<PushJobData>,
    @Inject(appConfig.KEY) private readonly app: AppConfig,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly firebase: FirebaseService,
    private readonly devices: PushDevicesService,
  ) {}

  /**
   * Antrekan push ke sejumlah user. `dedupeKey` (opsional) menahan push tipe sama untuk rujukan
   * yang sama dalam DEDUPE_TTL_SEC (anti-spam). Tidak pernah melempar error ke pemanggil.
   */
  async enqueue(
    userIds: Array<string | null | undefined>,
    payload: PushPayload,
    opts: { dedupeKey?: string } = {},
  ): Promise<void> {
    try {
      const ids = [...new Set(userIds.filter((id): id is string => Boolean(id)))];
      if (!ids.length) return;
      if (opts.dedupeKey) {
        const ok = await this.redis.set(
          `push:dedupe:${opts.dedupeKey}`,
          '1',
          'EX',
          DEDUPE_TTL_SEC,
          'NX',
        );
        if (ok !== 'OK') return; // sudah dikirim baru-baru ini
      }
      await this.queue.add(
        PUSH_JOB,
        { userIds: ids, payload },
        {
          priority: payload.urgent ? JobPriority.HIGH : JobPriority.NORMAL,
          attempts: 3,
          backoff: { type: 'exponential', delay: 3_000 },
          removeOnComplete: true,
          removeOnFail: { count: 200 },
        },
      );
    } catch (err) {
      this.logger.warn(`Gagal mengantre push ${payload.type}: ${String(err)}`);
    }
  }

  /**
   * Kirim sebenarnya (dipanggil PushProcessor): ambil token aktif, kirim per potongan 500, cabut
   * token yang ditolak permanen. Mengembalikan ringkasan (dipakai test/metrik).
   */
  async deliver(data: PushJobData): Promise<{ sent: number; failed: number; revoked: number }> {
    const tokens = await this.devices.activeTokens(data.userIds);
    if (!tokens.length) return { sent: 0, failed: 0, revoked: 0 };

    const messaging = this.firebase.messaging;
    if (!messaging) {
      this.logger.debug(`Push nonaktif — ${tokens.length} token dilewati (${data.payload.type}).`);
      return { sent: 0, failed: 0, revoked: 0 };
    }

    let sent = 0;
    let failed = 0;
    const dead: string[] = [];
    for (let i = 0; i < tokens.length; i += FCM_CHUNK) {
      const chunk = tokens.slice(i, i + FCM_CHUNK);
      const res = await messaging.sendEachForMulticast({
        tokens: chunk,
        ...this.buildMessage(data.payload),
      });
      sent += res.successCount;
      failed += res.failureCount;
      res.responses.forEach((r, idx) => {
        if (!r.success && r.error && DEAD_TOKEN_CODES.has(r.error.code)) dead.push(chunk[idx]);
      });
    }
    await this.devices.revokeTokens(dead);
    return { sent, failed, revoked: dead.length };
  }

  /** Bangun pesan FCM (tanpa `tokens`). Data-only bila `silent`. */
  buildMessage(payload: PushPayload): Omit<MulticastMessage, 'tokens'> {
    const data: Record<string, string> = { type: payload.type, ...(payload.data ?? {}) };
    if (payload.url) data.url = payload.url;
    const urgency = payload.urgent ? 'high' : 'normal';
    const msg: Omit<MulticastMessage, 'tokens'> = {
      data,
      webpush: {
        headers: {
          Urgency: urgency,
          ...(payload.ttlSeconds !== undefined && { TTL: String(payload.ttlSeconds) }),
        },
        ...(payload.url && { fcmOptions: { link: this.absoluteUrl(payload.url) } }),
      },
      android: {
        priority: payload.urgent ? 'high' : 'normal',
        ...(payload.ttlSeconds !== undefined && { ttl: payload.ttlSeconds * 1000 }),
      },
    };
    if (!payload.silent) {
      msg.notification = { title: payload.title, body: payload.body };
    }
    return msg;
  }

  private absoluteUrl(path: string): string {
    if (/^https?:\/\//.test(path)) return path;
    return `${this.app.webUrl.replace(/\/$/, '')}${path.startsWith('/') ? '' : '/'}${path}`;
  }
}
