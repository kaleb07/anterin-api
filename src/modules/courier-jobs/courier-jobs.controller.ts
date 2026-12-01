import { Controller, Get, Query, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '@/common/decorators';
import type { Paginated } from '@/common/dto/pagination.dto';
import { JsonNullInterceptor } from '@/common/interceptors/json-null.interceptor';
import type { AuthUser } from '@/common/types/auth-user';
import { PartnerActiveGuard } from '@/modules/partners/access/partner-active.guard';
import { CourierAvailabilityService } from '@/modules/tracking/courier-availability.service';
import {
  CourierCurrentJobResponse,
  type CourierJobItemResponse,
  CourierJobsQueryDto,
  CourierStatsResponse,
} from './dto/courier-jobs.dto';
import { CourierHistoryService } from './courier-history.service';
import { CourierStatsService } from './courier-stats.service';

@ApiTags('kurir / statistik')
@ApiBearerAuth('access-token')
@Roles('COURIER')
@Controller('courier')
export class CourierStatsController {
  constructor(private readonly stats: CourierStatsService) {}

  @Get('stats')
  @ApiOperation({
    summary: 'Ringkasan beranda & pendapatan (K01, K03) — hari ini, minggu ini, rating, penerimaan',
    description:
      'Tanpa PartnerActiveGuard (kurir baru mendapat nol). Hari & minggu (Senin–Minggu) menurut WIB; ' +
      'pendapatan dari order/kiriman yang selesai; menit online dari sesi online yang beririsan dengan hari ini.',
  })
  @ApiOkResponse({ type: CourierStatsResponse })
  get(@CurrentUser() u: AuthUser): Promise<CourierStatsResponse> {
    return this.stats.stats(u.id);
  }
}

@ApiTags('kurir / pekerjaan')
@ApiBearerAuth('access-token')
@Roles('COURIER')
// Operasional mitra: 403 PARTNER_NOT_APPROVED sampai pendaftaran disetujui admin.
@UseGuards(PartnerActiveGuard)
@Controller('courier/jobs')
export class CourierJobsController {
  constructor(
    private readonly availability: CourierAvailabilityService,
    private readonly history: CourierHistoryService,
  ) {}

  @Get('current')
  @UseInterceptors(JsonNullInterceptor)
  @ApiOperation({
    summary: 'Pekerjaan aktif kurir (makanan atau kiriman) — JSON null bila tidak ada',
    description:
      'Detail lengkap: GET /courier/orders/:id (FOOD) atau GET /courier/parcels/:id (PARCEL).',
  })
  @ApiOkResponse({ type: CourierCurrentJobResponse })
  async current(@CurrentUser() u: AuthUser): Promise<CourierCurrentJobResponse | null> {
    const job = await this.availability.currentJob(u.id);
    return job
      ? { type: job.type, id: job.id, code: job.code, status: job.status, stage: job.stage }
      : null;
  }

  @Get()
  @ApiOperation({
    summary: 'Riwayat gabungan (K04): makanan + kiriman, termasuk yang dibatalkan',
    description:
      'Terbaru dulu (waktu selesai/batal/dibuat). Pendapatan Rp0 untuk yang dibatalkan; `rating` dari pelanggan.',
  })
  list(
    @CurrentUser() u: AuthUser,
    @Query() q: CourierJobsQueryDto,
  ): Promise<Paginated<CourierJobItemResponse>> {
    return this.history.list(u.id, q);
  }
}
