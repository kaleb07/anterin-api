import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import type { OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { OrdersService } from './orders.service';

/**
 * - `auto-cancel`: job tertunda 5 menit per pesanan (04f).
 * - `auto-cancel-sweep`: tiap menit, jaring pengaman bila job tertunda hilang.
 */
@Processor(QueueName.ORDERS)
export class OrdersProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    private readonly orders: OrdersService,
    @InjectQueue(QueueName.ORDERS) private readonly queue: Queue,
    @InjectPinoLogger(OrdersProcessor.name) private readonly logger: PinoLogger,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'auto-cancel-sweep',
      { pattern: '* * * * *' },
      { name: 'auto-cancel-sweep' },
    );
  }

  async process(job: Job<{ orderId?: string }>): Promise<void> {
    if (job.name === 'auto-cancel' && job.data.orderId) {
      await this.orders.autoCancel(job.data.orderId);
    } else if (job.name === 'auto-cancel-sweep') {
      const n = await this.orders.autoCancelOverdue();
      if (n) this.logger.info({ cancelled: n }, 'Pesanan batal otomatis (warung tidak merespons)');
    }
  }
}
