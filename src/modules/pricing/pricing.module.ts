import { Module } from '@nestjs/common';
import { AddressesModule } from '@/modules/addresses/addresses.module';
import { PromoRulesModule } from '@/modules/promos/promo-rules.module';
import { ServiceAreasModule } from '@/modules/service-areas/service-areas.module';
import { ShopsModule } from '@/modules/shops/shops.module';
import { PricingController } from './pricing.controller';
import { PricingService } from './pricing.service';
import { QuoteService } from './quote.service';

@Module({
  imports: [ShopsModule, AddressesModule, PromoRulesModule, ServiceAreasModule],
  controllers: [PricingController],
  providers: [PricingService, QuoteService],
  exports: [PricingService, QuoteService],
})
export class PricingModule {}
