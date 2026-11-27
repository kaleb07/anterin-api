import { Module } from '@nestjs/common';
import { ShopsModule } from '@/modules/shops/shops.module';
import { AdminPromosController, MerchantPromosController } from './promos.controller';
import { PromoRulesModule } from './promo-rules.module';
import { PromosService } from './promos.service';

@Module({
  imports: [ShopsModule, PromoRulesModule],
  controllers: [MerchantPromosController, AdminPromosController],
  providers: [PromosService],
  exports: [PromosService],
})
export class PromosModule {}
