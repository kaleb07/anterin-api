import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { AuthModule } from '@/modules/auth/auth.module';
import { ChatModule } from '@/modules/chat/chat.module';
import { CouriersModule } from '@/modules/couriers/couriers.module';
import { OrdersModule } from '@/modules/orders/orders.module';
import { ParcelsModule } from '@/modules/parcels/parcels.module';
import { CourierAvailabilityService } from './courier-availability.service';
import { CourierPresenceService } from './courier-presence.service';
import { CourierStatusController } from './courier-status.controller';
import { PublicTrackingController } from './public-tracking.controller';
import { TrackingRouteController } from './tracking-route.controller';
import { TrackingGateway } from './tracking.gateway';
import { TrackingProcessor } from './tracking.processor';
import { TrackingService } from './tracking.service';

@Module({
  imports: [
    BullModule.registerQueue({ name: QueueName.TRACKING }),
    AuthModule,
    ChatModule,
    CouriersModule,
    OrdersModule,
    ParcelsModule,
  ],
  controllers: [CourierStatusController, PublicTrackingController, TrackingRouteController],
  providers: [
    CourierPresenceService,
    CourierAvailabilityService,
    TrackingService,
    TrackingGateway,
    TrackingProcessor,
  ],
  exports: [CourierPresenceService, CourierAvailabilityService, TrackingService],
})
export class TrackingModule {}
