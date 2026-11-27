import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import type { OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { TopupsService } from './topups.service';

/** Kedaluwarsa top up 24 jam (job tertunda per top up) + sapuan per jam sebagai jaring pengaman. */
@Processor(QueueName.TOPUPS)
export class TopupsProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    private readonly topups: TopupsService,
    @InjectQueue(QueueName.TOPUPS) private readonly queue: Queue,
    @InjectPinoLogger(TopupsProcessor.name) private readonly logger: PinoLogger,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'expire-overdue',
      { pattern: '5 * * * *' },
      { name: 'expire-overdue' },
    );
  }

  async process(job: Job<{ topupId?: string }>): Promise<void> {
    if (job.name === 'expire' && job.data.topupId) {
      await this.topups.expire(job.data.topupId);
    } else if (job.name === 'expire-overdue') {
      const n = await this.topups.expireOverdue();
      if (n) this.logger.info({ expired: n }, 'Top up kedaluwarsa');
    }
  }
}
