import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import type { OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { type DispatchJobData, DispatchService } from './dispatch.service';

/**
 * - `search`: satu langkah pencarian kurir (dijadwalkan ulang otomatis bila belum ada kandidat).
 * - `round-timeout`: gelombang rebutan habis waktunya → gelombang berikutnya.
 * - `offer-timeout`: (antrean lama sebelum rebutan) satu tawaran habis waktunya.
 * - `offer-sweep`: tiap menit, jaring pengaman tawaran yang timeout-nya terlewat.
 */
@Processor(QueueName.DISPATCH, { concurrency: 5 })
export class DispatchProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    private readonly dispatch: DispatchService,
    @InjectQueue(QueueName.DISPATCH) private readonly queue: Queue,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'offer-sweep',
      { pattern: '* * * * *' },
      { name: 'offer-sweep' },
    );
  }

  async process(job: Job<DispatchJobData>): Promise<void> {
    if ((job.name === 'search' || job.name === 'round-timeout') && job.data.type && job.data.id) {
      await this.dispatch.search(job.data.type, job.data.id);
    } else if (job.name === 'offer-timeout' && job.data.offerId) {
      await this.dispatch.expire(job.data.offerId);
    } else if (job.name === 'offer-sweep') {
      await this.dispatch.expireOverdue();
    }
  }
}
