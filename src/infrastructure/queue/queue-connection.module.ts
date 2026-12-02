import { createRequire } from 'node:module';
import { Module } from '@nestjs/common';
import type { createIORedisClient } from 'bullmq';
import { appConfig, type AppConfig } from '@/config/app.config';
import { BULL_CONNECTION } from './queue.constants';

/** Klien ioredis versi milik BullMQ (bukan ioredis aplikasi — beda mayor, tipe & internal beda). */
export type BullRedis = Parameters<typeof createIORedisClient>[0];

type BullIORedis = {
  Redis: new (url: string, options: Record<string, unknown>) => BullRedis;
};

/**
 * Muat ioredis dari dependensi BullMQ sendiri agar versinya selalu sama dengan yang diuji BullMQ.
 * Aplikasi memakai ioredis 6, sedangkan BullMQ membawa ioredis 5.
 */
function bullIORedis(): BullIORedis {
  return createRequire(require.resolve('bullmq'))('ioredis') as BullIORedis;
}

/**
 * Satu koneksi Redis BERSAMA untuk semua Queue & Worker BullMQ (perintah non-blocking). Tanpa ini
 * tiap Queue dan tiap Worker membuka koneksinya sendiri (≈ 30 koneksi per instance), padahal Key
 * Value Free Render dibatasi 50 koneksi dan saat deploy dua instance hidup bersamaan. Worker tetap
 * membuka satu koneksi blocking sendiri (BullMQ menduplikasi koneksi ini) → ≈ 13 per instance.
 *
 * `maxRetriesPerRequest: null` wajib untuk koneksi yang dipakai Worker. BullMQ tidak menutup
 * koneksi bersama; QueueShutdownService yang menutupnya di fase terakhir shutdown.
 */
@Module({
  providers: [
    {
      provide: BULL_CONNECTION,
      inject: [appConfig.KEY],
      useFactory: (cfg: AppConfig): BullRedis =>
        new (bullIORedis().Redis)(cfg.redisUrl, {
          maxRetriesPerRequest: null,
          enableReadyCheck: true,
          connectionName: 'anterin-api:bull',
        }),
    },
  ],
  exports: [BULL_CONNECTION],
})
export class QueueConnectionModule {}
