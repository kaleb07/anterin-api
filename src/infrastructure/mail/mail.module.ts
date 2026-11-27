import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { brevoConfig, type BrevoConfig } from '@/config/brevo.config';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { BrevoClient } from './brevo.client';
import { MailProcessor } from './mail.processor';
import { MailService } from './mail.service';
import { MAIL_TRANSPORT } from './mail.types';

@Global()
@Module({
  imports: [BullModule.registerQueue({ name: QueueName.MAIL })],
  providers: [
    BrevoClient,
    {
      // Brevo nonaktif (kredensial kosong) → null: email dicatat SKIPPED. Test menimpa token ini.
      provide: MAIL_TRANSPORT,
      inject: [brevoConfig.KEY, BrevoClient],
      useFactory: (cfg: BrevoConfig, brevo: BrevoClient) => (cfg.enabled ? brevo : null),
    },
    MailService,
    MailProcessor,
  ],
  exports: [MailService],
})
export class MailModule {}
