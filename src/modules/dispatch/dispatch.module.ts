import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { CouriersModule } from '@/modules/couriers/couriers.module';
import { OrdersModule } from '@/modules/orders/orders.module';
import { ParcelsModule } from '@/modules/parcels/parcels.module';
import { PushModule } from '@/modules/push/push.module';
import { ShopsModule } from '@/modules/shops/shops.module';
import { TrackingModule } from '@/modules/tracking/tracking.module';
import { CourierOffersController } from './dispatch.controller';
import { DispatchProcessor } from './dispatch.processor';
import { DispatchService } from './dispatch.service';

@Module({
  imports: [
    BullModule.registerQueue({ name: QueueName.DISPATCH }),
    TrackingModule,
    CouriersModule,
    OrdersModule,
    ParcelsModule,
    PushModule,
    ShopsModule,
  ],
  controllers: [CourierOffersController],
  providers: [DispatchService, DispatchProcessor],
  exports: [DispatchService],
})
export class DispatchModule {}
