import { Module } from '@nestjs/common';
import { NotificationsModule } from '@/modules/notifications/notifications.module';
import { OrdersModule } from '@/modules/orders/orders.module';
import { ParcelsModule } from '@/modules/parcels/parcels.module';
import { ShopsModule } from '@/modules/shops/shops.module';
import { TicketsModule } from '@/modules/tickets/tickets.module';
import { UploadsModule } from '@/modules/uploads/uploads.module';
import { UsersModule } from '@/modules/users/users.module';
import { AdminTicketsController, ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

@Module({
  imports: [
    TicketsModule,
    NotificationsModule,
    OrdersModule,
    ParcelsModule,
    ShopsModule,
    UploadsModule,
    UsersModule,
  ],
  controllers: [ReportsController, AdminTicketsController],
  providers: [ReportsService],
})
export class ReportsModule {}
