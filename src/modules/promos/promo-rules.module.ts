import { Module } from '@nestjs/common';
import { PromoRedemptionsService } from './promo-redemptions.service';
import { PromoRulesReadService } from './promo-rules-read.service';

/** Pembacaan promo tanpa ketergantungan ke modul lain (dipakai shops & pricing). */
@Module({
  providers: [PromoRulesReadService, PromoRedemptionsService],
  exports: [PromoRulesReadService, PromoRedemptionsService],
})
export class PromoRulesModule {}
