import { Global, Module } from '@nestjs/common';
import { EMAIL_TEMPLATE_SOURCE } from '@/infrastructure/mail/mail.types';
import { UsersModule } from '@/modules/users/users.module';
import { AdminTemplatesController, PagesController } from './templates.controller';
import { TemplatesService } from './templates.service';

/** Global agar MailProcessor bisa memakai EMAIL_TEMPLATE_SOURCE (versi ACTIVE dari DB). */
@Global()
@Module({
  imports: [UsersModule],
  controllers: [AdminTemplatesController, PagesController],
  providers: [TemplatesService, { provide: EMAIL_TEMPLATE_SOURCE, useExisting: TemplatesService }],
  exports: [TemplatesService, EMAIL_TEMPLATE_SOURCE],
})
export class TemplatesModule {}
