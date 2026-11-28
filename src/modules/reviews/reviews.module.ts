import { Module } from '@nestjs/common';
import { OrdersModule } from '@/modules/orders/orders.module';
import { ParcelsModule } from '@/modules/parcels/parcels.module';
import { PartnersModule } from '@/modules/partners/partners.module';
import { ShopsModule } from '@/modules/shops/shops.module';
import { UsersModule } from '@/modules/users/users.module';
import { ReviewsController } from './reviews.controller';
import { ReviewsService } from './reviews.service';

@Module({
  imports: [OrdersModule, ParcelsModule, PartnersModule, ShopsModule, UsersModule],
  controllers: [ReviewsController],
  providers: [ReviewsService],
})
export class ReviewsModule {}
