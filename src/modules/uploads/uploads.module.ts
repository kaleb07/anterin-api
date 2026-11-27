import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { AssetsProcessor } from './assets.processor';
import { UploadsController } from './uploads.controller';
import { UploadsService } from './uploads.service';

@Module({
  imports: [BullModule.registerQueue({ name: QueueName.ASSETS })],
  controllers: [UploadsController],
  providers: [UploadsService, AssetsProcessor],
  exports: [UploadsService],
})
export class UploadsModule {}
