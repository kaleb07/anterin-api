import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, Roles } from '@/common/decorators';
import type { Paginated } from '@/common/dto/pagination.dto';
import { IdempotencyInterceptor } from '@/common/interceptors/idempotency.interceptor';
import { ParseCuidPipe } from '@/common/pipes/parse-cuid.pipe';
import type { AuthUser } from '@/common/types/auth-user';
import {
  AdminTopupListQueryDto,
  AdminTopupResponse,
  CreateTopupDto,
  RejectDto,
  SubmitTopupProofDto,
  TopupResponse,
} from '@/modules/wallet/dto/wallet.dto';
import { TopupsService } from './topups.service';

@ApiTags('saldo / top up')
@ApiBearerAuth('access-token')
@Roles('CUSTOMER')
@Controller('wallet/topups')
export class TopupsController {
  constructor(private readonly topups: TopupsService) {}

  @Post()
  @UseInterceptors(IdempotencyInterceptor)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'UUID per pengajuan (cegah dobel)',
  })
  @ApiOperation({
    summary: 'Buat top up (11b) → nominal + kode unik 3 digit, batas transfer 24 jam (11c)',
  })
  @ApiCreatedResponse({ type: TopupResponse })
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateTopupDto): Promise<TopupResponse> {
    return this.topups.create(u.id, dto.amount);
  }

  @Get()
  @ApiOperation({ summary: 'Riwayat permintaan top up' })
  @ApiOkResponse({ type: [TopupResponse] })
  list(@CurrentUser() u: AuthUser): Promise<TopupResponse[]> {
    return this.topups.listMine(u.id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Status top up (11e/11i)' })
  @ApiOkResponse({ type: TopupResponse })
  get(@CurrentUser() u: AuthUser, @Param('id', ParseCuidPipe) id: string): Promise<TopupResponse> {
    return this.topups.getMine(u.id, id);
  }

  @Post(':id/proof')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      '"Kirim bukti" (11d) / "Unggah ulang bukti" (11i) — unggah dulu via POST /uploads/signature purpose TOPUP_PROOF',
    description:
      'AWAITING_TRANSFER (belum lewat batas transfer) → AWAITING_REVIEW. Juga REJECTED → ' +
      'AWAITING_REVIEW selama `reuploadDeadline` belum lewat (24 jam sejak ditolak, maks. 3 ' +
      'penolakan). 409 TOPUP_INVALID_STATE dengan `details.reason`: REUPLOAD_WINDOW_PASSED | ' +
      'REUPLOAD_LIMIT | TOTAL_AMOUNT_IN_USE (nominal transfer sedang dipakai top up terbuka lain).',
  })
  @ApiOkResponse({ type: TopupResponse })
  proof(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: SubmitTopupProofDto,
  ): Promise<TopupResponse> {
    return this.topups.submitProof(u.id, id, dto);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Batalkan top up yang belum ditransfer' })
  @ApiOkResponse({ type: TopupResponse })
  cancel(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
  ): Promise<TopupResponse> {
    return this.topups.cancel(u.id, id);
  }
}

@ApiTags('admin / top up')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin/topups')
export class AdminTopupsController {
  constructor(private readonly topups: TopupsService) {}

  @Get()
  @ApiOperation({ summary: 'Antrean top up (default menunggu verifikasi, terlama dulu)' })
  list(@Query() q: AdminTopupListQueryDto): Promise<Paginated<AdminTopupResponse>> {
    return this.topups.adminList(q.status, q.page, q.limit);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Detail top up (A03): bukti, saldo sekarang/sesudah, cek bukti ganda' })
  @ApiOkResponse({ type: AdminTopupResponse })
  get(@Param('id', ParseCuidPipe) id: string): Promise<AdminTopupResponse> {
    return this.topups.adminGet(id);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '"Setujui & tambah saldo" — jurnal ledger + audit' })
  @ApiOkResponse({ type: AdminTopupResponse })
  approve(
    @CurrentUser() admin: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
  ): Promise<AdminTopupResponse> {
    return this.topups.approve(admin.id, id);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '"Tolak" dengan alasan (11i) — audit' })
  @ApiOkResponse({ type: AdminTopupResponse })
  reject(
    @CurrentUser() admin: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: RejectDto,
  ): Promise<AdminTopupResponse> {
    return this.topups.reject(admin.id, id, dto.reason);
  }
}
