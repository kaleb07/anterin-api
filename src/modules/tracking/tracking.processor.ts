import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import type { OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { TrackingService } from './tracking.service';

/** Jejak perjalanan (`TripPoint`) disimpan 30 hari; dibersihkan tiap hari 03.10 WIB (20.10 UTC). */
export const TRIP_RETENTION_DAYS = 30;

@Processor(QueueName.TRACKING)
export class TrackingProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    private readonly tracking: TrackingService,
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
  }

  async process(job: Job): Promise<void> {
    if (job.name !== 'cleanup-trip-points') return;
    const removed = await this.tracking.cleanupTripPoints(
      new Date(Date.now() - TRIP_RETENTION_DAYS * 86_400_000),
    );
    if (removed) this.logger.info({ removed }, 'Jejak perjalanan lama dihapus');
  }
}
