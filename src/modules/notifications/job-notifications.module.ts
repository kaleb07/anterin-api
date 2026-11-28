import { Module } from '@nestjs/common';
import { OrdersModule } from '@/modules/orders/orders.module';
import { ParcelsModule } from '@/modules/parcels/parcels.module';
import { ShopsModule } from '@/modules/shops/shops.module';
import { UsersModule } from '@/modules/users/users.module';
import { JobNotificationsListener } from './job-notifications.listener';
import { NotificationsModule } from './notifications.module';

@Module({
  imports: [NotificationsModule, OrdersModule, ParcelsModule, ShopsModule, UsersModule],
  providers: [JobNotificationsListener],
})
export class JobNotificationsModule {}
