import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { MulticastMessage } from 'firebase-admin/messaging';
import type { Redis } from 'ioredis';
import { type AppConfig, appConfig } from '@/config/app.config';
import { FirebaseService } from '@/infrastructure/firebase/firebase.service';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';
import { JobPriority, QueueName } from '@/infrastructure/queue/queue.constants';
import { PushDevicesService } from './push-devices.service';
import { renderText } from '@/common/utils/template';
import { PUSH_BODY_MAX, PUSH_TITLE_MAX } from './push-template-catalog';
import {
  DEDUPE_TTL_SEC,
  PUSH_JOB,
  PUSH_TEMPLATE_SOURCE,
  type PushJobData,
  type PushPayload,
  type PushTemplateSource,
} from './push.types';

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
    @Optional()
    @Inject(PUSH_TEMPLATE_SOURCE)
    private readonly templates: PushTemplateSource | null = null,
  ) {}

  /**
   * Terapkan template teks push aktif (A10) untuk type ini. Variabel: `title`/`body` (teks bawaan
   * sistem), isi `data` & `vars`. Hasil kosong / template tak ada / galat → teks bawaan.
   */
  async applyTemplate(payload: PushPayload): Promise<PushPayload> {
    if (payload.silent || !this.templates) return payload;
    let tpl: { title: string; body: string } | null = null;
    try {
      tpl = await this.templates.resolvePush(payload.type);
    } catch (err) {
      this.logger.warn(`Template push ${payload.type} gagal dibaca: ${String(err)}`);
    }
    if (!tpl) return payload;
    const vars = {
      ...(payload.data ?? {}),
      ...(payload.vars ?? {}),
      title: payload.title,
      body: payload.body,
    };
    const title = renderText(tpl.title, vars).trim().slice(0, PUSH_TITLE_MAX);
    const body = renderText(tpl.body, vars).trim().slice(0, PUSH_BODY_MAX);
    return { ...payload, title: title || payload.title, body: body || payload.body };
  }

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

    const message = this.buildMessage(await this.applyTemplate(data.payload));
    let sent = 0;
    let failed = 0;
    const dead: string[] = [];
    for (let i = 0; i < tokens.length; i += FCM_CHUNK) {
      const chunk = tokens.slice(i, i + FCM_CHUNK);
      const res = await messaging.sendEachForMulticast({
        tokens: chunk,
        ...message,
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

  /**
   * Bangun pesan FCM (tanpa `tokens`). Selalu **data-only**: judul & isi ada di `data.title` /
   * `data.body` sehingga service worker FE yang menampilkan notifikasi (tag anti-dobel,
   * `requireInteraction` untuk tawaran, getar, dan tanpa notifikasi sistem saat tab aktif) – blok
   * `notification` FCM akan ditampilkan otomatis oleh browser/SDK dan menyebabkan dobel.
   * `silent` → `data.silent = '1'` (SW tidak menampilkan apa pun, mis. menutup kartu tawaran).
   */
  buildMessage(payload: PushPayload): Omit<MulticastMessage, 'tokens'> {
    const data: Record<string, string> = { type: payload.type, ...(payload.data ?? {}) };
    if (payload.silent) data.silent = '1';
    else {
      data.title = payload.title;
      data.body = payload.body;
    }
    if (payload.url) data.url = payload.url;
    return {
      data,
      webpush: {
        headers: {
          Urgency: payload.urgent ? 'high' : 'normal',
          ...(payload.ttlSeconds !== undefined && { TTL: String(payload.ttlSeconds) }),
        },
      },
      android: {
        priority: payload.urgent ? 'high' : 'normal',
        ...(payload.ttlSeconds !== undefined && { ttl: payload.ttlSeconds * 1000 }),
      },
    };
  }
}
