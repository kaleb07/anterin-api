import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { UploadsModule } from '@/modules/uploads/uploads.module';
import { NotificationsModule } from '@/modules/notifications/notifications.module';
import { UsersModule } from '@/modules/users/users.module';
import { AdminTopupsController, TopupsController } from './topups.controller';
import { TopupsProcessor } from './topups.processor';
import { TopupsService } from './topups.service';

@Module({
  imports: [
    BullModule.registerQueue({ name: QueueName.TOPUPS }),
    UploadsModule,
    UsersModule,
    NotificationsModule,
  ],
  controllers: [TopupsController, AdminTopupsController],
  providers: [TopupsService, TopupsProcessor],
  exports: [TopupsService],
})
export class TopupsModule {}
