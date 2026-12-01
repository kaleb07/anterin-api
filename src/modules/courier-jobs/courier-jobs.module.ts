import { Module } from '@nestjs/common';
import { OrdersModule } from '@/modules/orders/orders.module';
import { ParcelsModule } from '@/modules/parcels/parcels.module';
import { TrackingModule } from '@/modules/tracking/tracking.module';
import { CourierJobsController, CourierStatsController } from './courier-jobs.controller';
import { CourierHistoryService } from './courier-history.service';
import { CourierStatsService } from './courier-stats.service';

/** Statistik, pekerjaan aktif & riwayat gabungan kurir (K01, K03, K04). */
@Module({
  imports: [OrdersModule, ParcelsModule, TrackingModule],
  controllers: [CourierStatsController, CourierJobsController],
  providers: [CourierStatsService, CourierHistoryService],
})
export class CourierJobsModule {}
