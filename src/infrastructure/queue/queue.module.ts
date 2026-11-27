import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { appConfig, type AppConfig } from '@/config/app.config';
import { QUEUE_PREFIX } from './queue.constants';
import { bullConnectionFromUrl } from './redis-connection';

/** Koneksi BullMQ global. Queue didaftarkan oleh modul pemiliknya (`BullModule.registerQueue`). */
@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [appConfig.KEY],
      useFactory: (cfg: AppConfig) => ({
        connection: bullConnectionFromUrl(cfg.redisUrl),
        prefix: QUEUE_PREFIX,
      }),
    }),
  ],
})
export class QueueModule {}
