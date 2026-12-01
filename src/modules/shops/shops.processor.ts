import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import type { OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import type { ShopJob } from './shop-operations.service';
import { ShopsService } from './shops.service';

/**
 * - `break-end`: job tertunda per "tutup sementara" → opStatus kembali OPEN tepat waktu.
 * - `break-end-sweep`: tiap menit, jaring pengaman bila job tertunda hilang.
 * Pelanggan tidak menunggu job: `openState` sudah menganggap istirahat yang lewat sebagai selesai.
 */
@Processor(QueueName.SHOPS)
export class ShopsProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    private readonly shops: ShopsService,
    @InjectQueue(QueueName.SHOPS) private readonly queue: Queue,
    @InjectPinoLogger(ShopsProcessor.name) private readonly logger: PinoLogger,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'break-end-sweep',
      { pattern: '* * * * *' },
      { name: 'break-end-sweep' },
    );
  }

  async process(job: Job<ShopJob>): Promise<void> {
    if (job.name === 'break-end' && job.data.shopId) {
      await this.shops.reopenExpiredBreaks(new Date(), job.data.shopId);
    } else if (job.name === 'break-end-sweep') {
      const n = await this.shops.reopenExpiredBreaks();
      if (n) this.logger.info({ reopened: n }, 'Warung buka lagi setelah tutup sementara');
    }
  }
}
