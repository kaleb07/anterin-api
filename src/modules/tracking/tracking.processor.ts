import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import type { OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { CourierAvailabilityService } from './courier-availability.service';
import { TrackingService } from './tracking.service';

/** Jejak perjalanan (`TripPoint`) disimpan 30 hari; dibersihkan tiap hari 03.10 WIB (20.10 UTC). */
export const TRIP_RETENTION_DAYS = 30;

/**
 * - `cleanup-trip-points`: harian, hapus jejak > 30 hari.
 * - `courier-inactive-sweep`: tiap menit, kurir online tanpa lokasi 2 menit & tanpa pekerjaan
 *   aktif → offline otomatis (lihat CourierAvailabilityService.sweepInactive).
 */
@Processor(QueueName.TRACKING)
export class TrackingProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    private readonly tracking: TrackingService,
    private readonly availability: CourierAvailabilityService,
    @InjectQueue(QueueName.TRACKING) private readonly queue: Queue,
    @InjectPinoLogger(TrackingProcessor.name) private readonly logger: PinoLogger,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'cleanup-trip-points',
      { pattern: '10 20 * * *' },
      { name: 'cleanup-trip-points' },
    );
    await this.queue.upsertJobScheduler(
      'courier-inactive-sweep',
      { pattern: '* * * * *' },
      { name: 'courier-inactive-sweep' },
    );
  }

  async process(job: Job): Promise<void> {
    if (job.name === 'courier-inactive-sweep') {
      const offline = await this.availability.sweepInactive();
      if (offline) this.logger.info({ offline }, 'Kurir tidak aktif di-offline-kan');
      return;
    }
    if (job.name !== 'cleanup-trip-points') return;
    const removed = await this.tracking.cleanupTripPoints(
      new Date(Date.now() - TRIP_RETENTION_DAYS * 86_400_000),
    );
    if (removed) this.logger.info({ removed }, 'Jejak perjalanan lama dihapus');
  }
}
