import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { appConfig, type AppConfig } from '@/config/app.config';
import { QueueShutdownService } from './queue-shutdown.service';
import { QUEUE_PREFIX } from './queue.constants';
import { bullConnectionFromUrl } from './redis-connection';

/**
 * Koneksi BullMQ global. Queue didaftarkan oleh modul pemiliknya (`BullModule.registerQueue`).
 * Worker ditutup lebih awal saat shutdown (QueueShutdownService).
 */
@Global()
@Module({
  providers: [QueueShutdownService],
  imports: [
    DiscoveryModule,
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
