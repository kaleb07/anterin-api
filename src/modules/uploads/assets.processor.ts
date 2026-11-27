import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { type AssetJob, UploadsService } from './uploads.service';

@Processor(QueueName.ASSETS)
export class AssetsProcessor extends WorkerHost {
  constructor(
    private readonly uploads: UploadsService,
    @InjectPinoLogger(AssetsProcessor.name) private readonly logger: PinoLogger,
  ) {
    super();
  }

  async process(job: Job<AssetJob>): Promise<void> {
    if (job.name === 'delete') return this.uploads.deleteRemote(job.data);
    if (job.name === 'cleanup-orphans') {
      const n = await this.uploads.cleanupOrphans();
      this.logger.info({ removed: n }, 'Aset yatim dibersihkan');
    }
  }
}
