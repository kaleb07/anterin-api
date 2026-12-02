import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { type BullRedis, QueueConnectionModule } from './queue-connection.module';
import { QueueShutdownService } from './queue-shutdown.service';
import { BULL_CONNECTION, QUEUE_PREFIX } from './queue.constants';

/**
 * Koneksi BullMQ global. Queue didaftarkan oleh modul pemiliknya (`BullModule.registerQueue`).
 * Semua Queue & Worker berbagi satu koneksi Redis (QueueConnectionModule). Worker ditutup lebih
 * awal saat shutdown (QueueShutdownService).
 */
@Global()
@Module({
  providers: [QueueShutdownService],
  imports: [
    DiscoveryModule,
    QueueConnectionModule,
    BullModule.forRootAsync({
      imports: [QueueConnectionModule],
      inject: [BULL_CONNECTION],
      useFactory: (connection: BullRedis) => ({ connection, prefix: QUEUE_PREFIX }),
    }),
  ],
})
export class QueueModule {}
