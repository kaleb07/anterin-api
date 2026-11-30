import { Global, Module } from '@nestjs/common';
import { PartnerAccessService } from './partner-access.service';
import { PartnerActiveGuard } from './partner-active.guard';

/**
 * Global & hanya bergantung pada Prisma: dipakai modul orders, dispatch, tracking, shops dan
 * withdrawals tanpa import melingkar ke `PartnersModule`.
 */
@Global()
@Module({
  providers: [PartnerAccessService, PartnerActiveGuard],
  exports: [PartnerAccessService, PartnerActiveGuard],
})
export class PartnerAccessModule {}
