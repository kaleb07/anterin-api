import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import type { OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import {
  PartnerApplicationsService,
  UNVERIFIED_DRAFT_TTL_MS,
} from './partner-applications.service';

/**
 * - `purge-drafts` (tiap jam): akun mitra yang tidak memverifikasi email > 24 jam dihapus (akun +
 *   berkas).
 * - `remind-drafts` (tiap hari 09:00 WIB): email pengingat untuk mitra terverifikasi yang
 *   pendaftarannya masih DRAFT — tidak dihapus otomatis.
 */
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
    await this.queue.upsertJobScheduler(
      'remind-drafts',
      { pattern: '0 9 * * *', tz: 'Asia/Jakarta' },
      { name: 'remind-drafts' },
    );
  }

  async process(job: Job): Promise<void> {
    if (job.name === 'purge-drafts') {
      const removed = await this.applications.purgeAbandonedDrafts(
        new Date(Date.now() - UNVERIFIED_DRAFT_TTL_MS),
      );
      if (removed) this.logger.info({ removed }, 'Akun mitra yang tidak diverifikasi dihapus');
    } else if (job.name === 'remind-drafts') {
      const sent = await this.applications.remindStaleDrafts();
      if (sent) this.logger.info({ sent }, 'Pengingat lengkapi pendaftaran mitra dikirim');
    }
  }
}
