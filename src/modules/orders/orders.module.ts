import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { AddressesModule } from '@/modules/addresses/addresses.module';
import { PartnersModule } from '@/modules/partners/partners.module';
import { PricingModule } from '@/modules/pricing/pricing.module';
import { PromoRulesModule } from '@/modules/promos/promo-rules.module';
import { ShopsModule } from '@/modules/shops/shops.module';
import { NotificationsModule } from '@/modules/notifications/notifications.module';
import { UploadsModule } from '@/modules/uploads/uploads.module';
import { UsersModule } from '@/modules/users/users.module';
import {
  CourierOrdersController,
  CustomerOrdersController,
  MerchantOrdersController,
} from './orders.controller';
import { MerchantReportsController } from './merchant-reports.controller';
import { OrdersProcessor } from './orders.processor';
import { OrdersQueryService } from './orders-query.service';
import { OrdersService } from './orders.service';
import { SalesReportService } from './sales-report.service';

@Module({
  imports: [
    BullModule.registerQueue({ name: QueueName.ORDERS }),
    PricingModule,
    PromoRulesModule,
    ShopsModule,
    AddressesModule,
    UsersModule,
    PartnersModule,
    NotificationsModule,
    UploadsModule,
  ],
  controllers: [
    CustomerOrdersController,
    MerchantOrdersController,
    CourierOrdersController,
    MerchantReportsController,
  ],
  providers: [OrdersService, OrdersQueryService, OrdersProcessor, SalesReportService],
  exports: [OrdersService, OrdersQueryService],
})
export class OrdersModule {}
