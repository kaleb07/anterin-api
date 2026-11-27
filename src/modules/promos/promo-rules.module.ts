import { Module } from '@nestjs/common';
import { PromoRulesReadService } from './promo-rules-read.service';

/** Pembacaan promo tanpa ketergantungan ke modul lain (dipakai shops & pricing). */
@Module({
  providers: [PromoRulesReadService],
  exports: [PromoRulesReadService],
})
export class PromoRulesModule {}
