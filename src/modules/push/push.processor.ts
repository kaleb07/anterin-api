import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { PushService } from './push.service';
import type { PushJobData } from './push.types';

/** Worker pengiriman push (FCM). Token tidak pernah masuk log. */
@Processor(QueueName.PUSH, { concurrency: 5 })
export class PushProcessor extends WorkerHost {
  constructor(
    private readonly push: PushService,
    @InjectPinoLogger(PushProcessor.name) private readonly logger: PinoLogger,
  ) {
    super();
  }

  async process(job: Job<PushJobData>): Promise<void> {
    const { sent, failed, revoked } = await this.push.deliver(job.data);
    this.logger.debug(
      { type: job.data.payload.type, recipients: job.data.userIds.length, sent, failed, revoked },
      'Push terkirim',
    );
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<PushJobData> | undefined, err: Error): void {
    if (!job) return;
    this.logger.warn(
      { type: job.data.payload.type, attempt: job.attemptsMade },
      `Gagal kirim push: ${err.message}`,
    );
  }
}
