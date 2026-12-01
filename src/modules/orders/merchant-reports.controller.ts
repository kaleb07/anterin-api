import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '@/common/decorators';
import type { AuthUser } from '@/common/types/auth-user';
import { SalesReportQueryDto, SalesReportResponse } from './dto/sales-report.dto';
import { SalesReportService } from './sales-report.service';

/** Laporan warung — hanya baca, jadi tidak di balik PartnerActiveGuard. */
@ApiTags('laporan (warung)')
@ApiBearerAuth('access-token')
@Roles('MERCHANT')
@Controller('merchant/reports')
export class MerchantReportsController {
  constructor(private readonly sales: SalesReportService) {}

  @Get('sales')
  @ApiOperation({
    summary: 'Laporan penjualan (M14): total, grafik harian, menu terlaris',
    description:
      'Hanya pesanan selesai (DELIVERED), per tanggal WIB saat diantar. 404 SHOP_NOT_FOUND bila ' +
      'data warung belum diisi.',
  })
  @ApiOkResponse({ type: SalesReportResponse })
  get(@CurrentUser() u: AuthUser, @Query() q: SalesReportQueryDto): Promise<SalesReportResponse> {
    return this.sales.forMerchant(u.id, q.period);
  }
}
