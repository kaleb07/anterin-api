import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { AddressesModule } from '@/modules/addresses/addresses.module';
import { OrdersModule } from '@/modules/orders/orders.module';
import { PartnersModule } from '@/modules/partners/partners.module';
import { ServiceAreasModule } from '@/modules/service-areas/service-areas.module';
import { TicketsModule } from '@/modules/tickets/tickets.module';
import { UploadsModule } from '@/modules/uploads/uploads.module';
import { UsersModule } from '@/modules/users/users.module';
import { HistoryService } from './history.service';
import {
  CourierParcelsController,
  CustomerParcelsController,
  PublicTrackingController,
} from './parcels.controller';
import { ParcelsProcessor } from './parcels.processor';
import { ParcelsQueryService } from './parcels-query.service';
import { ParcelsService } from './parcels.service';

@Module({
  imports: [
    BullModule.registerQueue({ name: QueueName.PARCELS }),
    AddressesModule,
    UsersModule,
    UploadsModule,
    PartnersModule,
    TicketsModule,
    ServiceAreasModule,
    OrdersModule,
  ],
  controllers: [CustomerParcelsController, CourierParcelsController, PublicTrackingController],
  providers: [ParcelsService, ParcelsQueryService, HistoryService, ParcelsProcessor],
  exports: [ParcelsService, ParcelsQueryService],
})
export class ParcelsModule {}
