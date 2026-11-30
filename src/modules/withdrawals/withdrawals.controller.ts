import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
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
  AdminWithdrawalListQueryDto,
  AdminWithdrawalResponse,
  CompleteWithdrawalDto,
  CreateWithdrawalDto,
  RejectDto,
  WithdrawalResponse,
} from '@/modules/wallet/dto/wallet.dto';
import { PartnerActiveGuard } from '@/modules/partners/access/partner-active.guard';
import { WithdrawalsService } from './withdrawals.service';

@ApiTags('saldo / tarik saldo')
@ApiBearerAuth('access-token')
@Roles('CUSTOMER', 'MERCHANT', 'COURIER')
@Controller('wallet/withdrawals')
export class WithdrawalsController {
  constructor(private readonly withdrawals: WithdrawalsService) {}

  @Post()
  // Merchant/kurir: hanya bila pendaftaran sudah disetujui (pelanggan tidak terpengaruh).
  @UseGuards(PartnerActiveGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'UUID per pengajuan (cegah dobel)',
  })
  @ApiOperation({
    summary: '"Ajukan" tarik saldo (11g, M07, K03) — saldo dipindah ke DITAHAN',
    description: 'Min Rp50.000, tanpa biaya. 409 INSUFFICIENT_BALANCE bila saldo kurang.',
  })
  @ApiCreatedResponse({ type: WithdrawalResponse })
  create(
    @CurrentUser() u: AuthUser,
    @Body() dto: CreateWithdrawalDto,
  ): Promise<WithdrawalResponse> {
    return this.withdrawals.create(u.id, dto);
  }

  @Get()
  @ApiOperation({ summary: '"Status penarikan"' })
  @ApiOkResponse({ type: [WithdrawalResponse] })
  list(@CurrentUser() u: AuthUser): Promise<WithdrawalResponse[]> {
    return this.withdrawals.listMine(u.id);
  }

  @Get(':id')
  @ApiOkResponse({ type: WithdrawalResponse })
  get(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
  ): Promise<WithdrawalResponse> {
    return this.withdrawals.getMine(u.id, id);
  }
}

@ApiTags('admin / penarikan')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin/withdrawals')
export class AdminWithdrawalsController {
  constructor(private readonly withdrawals: WithdrawalsService) {}

  @Get()
  @ApiOperation({ summary: 'Antrean penarikan (batas 1×24 jam terdekat dulu)' })
  list(@Query() q: AdminWithdrawalListQueryDto): Promise<Paginated<AdminWithdrawalResponse>> {
    return this.withdrawals.adminList(q.status, q.page, q.limit);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Detail (A04): nomor rekening lengkap, "Nama cocok", saldo, penarikan sebelumnya',
  })
  @ApiOkResponse({ type: AdminWithdrawalResponse })
  get(@Param('id', ParseCuidPipe) id: string): Promise<AdminWithdrawalResponse> {
    return this.withdrawals.adminGet(id);
  }

  @Post(':id/complete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '"Tandai sudah ditransfer" + no. referensi (bukti opsional) — jurnal + audit',
  })
  @ApiOkResponse({ type: AdminWithdrawalResponse })
  complete(
    @CurrentUser() admin: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: CompleteWithdrawalDto,
  ): Promise<AdminWithdrawalResponse> {
    return this.withdrawals.complete(admin.id, id, dto);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '"Tolak" (11j) — saldo kembali — jurnal + audit' })
  @ApiOkResponse({ type: AdminWithdrawalResponse })
  reject(
    @CurrentUser() admin: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: RejectDto,
  ): Promise<AdminWithdrawalResponse> {
    return this.withdrawals.reject(admin.id, id, dto.reason);
  }
}
