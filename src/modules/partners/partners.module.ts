import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { AuthModule } from '@/modules/auth/auth.module';
import { BankAccountsModule } from '@/modules/bank-accounts/bank-accounts.module';
import { CouriersModule } from '@/modules/couriers/couriers.module';
import { ShopsModule } from '@/modules/shops/shops.module';
import { UploadsModule } from '@/modules/uploads/uploads.module';
import { UsersModule } from '@/modules/users/users.module';
import {
  AdminPartnerApplicationsController,
  PartnerApplicationController,
} from './controllers/partner-application.controller';
import {
  PartnerDraftController,
  PartnerRegistrationController,
} from './controllers/partner-registration.controller';
import { PartnerApplicationsService } from './partner-applications.service';
import { PartnerReviewService } from './partner-review.service';
import { PartnersProcessor } from './partners.processor';
import { RegistrationTokenGuard } from './registration-token.guard';
import { RegistrationTokenService } from './registration-token.service';

@Module({
  imports: [
    BullModule.registerQueue({ name: QueueName.PARTNERS }),
    UsersModule,
    AuthModule,
    BankAccountsModule,
    CouriersModule,
    ShopsModule,
    UploadsModule,
  ],
  controllers: [
    PartnerRegistrationController,
    PartnerDraftController,
    PartnerApplicationController,
    AdminPartnerApplicationsController,
  ],
  providers: [
    PartnerApplicationsService,
    PartnerReviewService,
    RegistrationTokenService,
    RegistrationTokenGuard,
    PartnersProcessor,
  ],
  exports: [PartnerApplicationsService],
})
export class PartnersModule {}
