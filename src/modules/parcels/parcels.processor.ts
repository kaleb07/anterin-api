import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import type { OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { ParcelsService } from './parcels.service';

/**
 * - `expire-search`: job tertunda 15 menit per kiriman (05l "Kurir tidak ditemukan").
 * - `expire-search-sweep`: tiap menit, jaring pengaman bila job tertunda hilang.
 */
@Processor(QueueName.PARCELS)
export class ParcelsProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    private readonly parcels: ParcelsService,
    @InjectQueue(QueueName.PARCELS) private readonly queue: Queue,
    @InjectPinoLogger(ParcelsProcessor.name) private readonly logger: PinoLogger,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'expire-search-sweep',
      { pattern: '* * * * *' },
      { name: 'expire-search-sweep' },
    );
  }

  async process(job: Job<{ parcelId?: string }>): Promise<void> {
    if (job.name === 'expire-search' && job.data.parcelId) {
      await this.parcels.expireSearch(job.data.parcelId);
    } else if (job.name === 'expire-search-sweep') {
      const n = await this.parcels.expireOverdue();
      if (n) this.logger.info({ expired: n }, 'Kiriman tanpa kurir dibatalkan');
    }
  }
}
