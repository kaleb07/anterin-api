import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import type { OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { PartnerApplicationsService } from './partner-applications.service';
import { REGISTRATION_TTL_SEC } from './registration-token.service';

/** Hapus draft pendaftaran mitra yang ditinggal > 24 jam (akun + berkas), setiap jam. */
@Processor(QueueName.PARTNERS)
export class PartnersProcessor extends WorkerHost implements OnModuleInit {
  constructor(
    private readonly applications: PartnerApplicationsService,
    @InjectQueue(QueueName.PARTNERS) private readonly queue: Queue,
    @InjectPinoLogger(PartnersProcessor.name) private readonly logger: PinoLogger,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'purge-drafts',
      { pattern: '15 * * * *' },
      { name: 'purge-drafts' },
    );
  }

  async process(job: Job): Promise<void> {
    if (job.name !== 'purge-drafts') return;
    const removed = await this.applications.purgeAbandonedDrafts(
      new Date(Date.now() - REGISTRATION_TTL_SEC * 1000),
    );
    if (removed) this.logger.info({ removed }, 'Draft pendaftaran mitra dihapus');
  }
}
