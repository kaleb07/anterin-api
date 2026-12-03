import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { NotificationsModule } from '@/modules/notifications/notifications.module';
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
import { PartnerRegistrationController } from './controllers/partner-registration.controller';
import { PartnerApplicationsService } from './partner-applications.service';
import { PartnerReviewService } from './partner-review.service';
import { PartnersProcessor } from './partners.processor';

@Module({
  imports: [
    BullModule.registerQueue({ name: QueueName.PARTNERS }),
    UsersModule,
    AuthModule,
    BankAccountsModule,
    CouriersModule,
    ShopsModule,
    UploadsModule,
    NotificationsModule,
  ],
  controllers: [
    PartnerRegistrationController,
    PartnerApplicationController,
    AdminPartnerApplicationsController,
  ],
  providers: [PartnerApplicationsService, PartnerReviewService, PartnersProcessor],
  exports: [PartnerApplicationsService],
})
export class PartnersModule {}
