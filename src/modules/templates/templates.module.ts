import { Global, Module } from '@nestjs/common';
import { EMAIL_TEMPLATE_SOURCE } from '@/infrastructure/mail/mail.types';
import { PUSH_TEMPLATE_SOURCE } from '@/modules/push/push.types';
import { UsersModule } from '@/modules/users/users.module';
import { AdminTemplatesController, PagesController } from './templates.controller';
import { TemplatesService } from './templates.service';

/**
 * Global agar MailProcessor (EMAIL_TEMPLATE_SOURCE) & PushService (PUSH_TEMPLATE_SOURCE) bisa memakai
 * versi ACTIVE dari DB tanpa mengimpor modul ini (hindari siklus).
 */
@Global()
@Module({
  imports: [UsersModule],
  controllers: [AdminTemplatesController, PagesController],
  providers: [
    TemplatesService,
    { provide: EMAIL_TEMPLATE_SOURCE, useExisting: TemplatesService },
    { provide: PUSH_TEMPLATE_SOURCE, useExisting: TemplatesService },
  ],
  exports: [TemplatesService, EMAIL_TEMPLATE_SOURCE, PUSH_TEMPLATE_SOURCE],
})
export class TemplatesModule {}
