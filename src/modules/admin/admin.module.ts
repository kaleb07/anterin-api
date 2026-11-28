import { Module } from '@nestjs/common';
import { AuthModule } from '@/modules/auth/auth.module';
import { NotificationsModule } from '@/modules/notifications/notifications.module';
import { OrdersModule } from '@/modules/orders/orders.module';
import { ParcelsModule } from '@/modules/parcels/parcels.module';
import { PartnersModule } from '@/modules/partners/partners.module';
import { ShopsModule } from '@/modules/shops/shops.module';
import { TicketsModule } from '@/modules/tickets/tickets.module';
import { TrackingModule } from '@/modules/tracking/tracking.module';
import { UsersModule } from '@/modules/users/users.module';
import { AdminDashboardService } from './admin-dashboard.service';
import { AdminOrdersService } from './admin-orders.service';
import { AdminSettingsService } from './admin-settings.service';
import { AdminUsersService } from './admin-users.service';
import {
  AdminController,
  AdminOrdersController,
  AdminSettingsController,
  AdminUsersController,
} from './admin.controller';

/** Halaman admin lintas modul (A01, A06, A07, A09, audit). Aksi tetap lewat service modul pemilik. */
@Module({
  imports: [
    AuthModule,
    UsersModule,
    NotificationsModule,
    OrdersModule,
    ParcelsModule,
    PartnersModule,
    ShopsModule,
    TicketsModule,
    TrackingModule,
  ],
  controllers: [
    AdminController,
    AdminSettingsController,
    AdminUsersController,
    AdminOrdersController,
  ],
  providers: [AdminDashboardService, AdminOrdersService, AdminSettingsService, AdminUsersService],
})
export class AdminModule {}
