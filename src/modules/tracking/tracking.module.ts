import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { AuthModule } from '@/modules/auth/auth.module';
import { CouriersModule } from '@/modules/couriers/couriers.module';
import { OrdersModule } from '@/modules/orders/orders.module';
import { ParcelsModule } from '@/modules/parcels/parcels.module';
import { CourierPresenceService } from './courier-presence.service';
import { CourierStatusController } from './courier-status.controller';
import { RealtimeService } from './realtime.service';
import { TrackingGateway } from './tracking.gateway';
import { TrackingProcessor } from './tracking.processor';
import { TrackingService } from './tracking.service';

@Module({
  imports: [
    BullModule.registerQueue({ name: QueueName.TRACKING }),
    AuthModule,
    CouriersModule,
    OrdersModule,
    ParcelsModule,
  ],
  controllers: [CourierStatusController],
  providers: [
    CourierPresenceService,
    RealtimeService,
    TrackingService,
    TrackingGateway,
    TrackingProcessor,
  ],
  exports: [CourierPresenceService, RealtimeService, TrackingService],
})
export class TrackingModule {}
