import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import { CurrentUser, Roles } from '@/common/decorators';
import { PaginationQueryDto } from '@/common/dto/pagination.dto';
import { ParseCuidPipe } from '@/common/pipes/parse-cuid.pipe';
import type { AuthUser } from '@/common/types/auth-user';
import { IsTrimmedString } from '@/common/validators';
import {
  RefundFunder,
  TicketCategory,
  TicketPriority,
  TicketResolution,
  TicketStatus,
} from '@/infrastructure/prisma/generated/enums';
import type { TicketReporterRole } from '@/modules/tickets/ticket-filters';
import { categoriesFor } from './report-categories';
import { ReportsService } from './reports.service';

const CUSTOMER_CATEGORIES = categoriesFor('CUSTOMER');
const MERCHANT_CATEGORIES = categoriesFor('MERCHANT');
const COURIER_CATEGORIES = categoriesFor('COURIER');
const REPORTER_ROLES: TicketReporterRole[] = ['CUSTOMER', 'MERCHANT', 'COURIER', 'SYSTEM'];

export class CustomerReportDto {
  @ApiProperty({ enum: CUSTOMER_CATEGORIES, description: '"Apa masalahnya?" (06e)' })
  @IsIn(CUSTOMER_CATEGORIES)
  category!: TicketCategory;

  @ApiPropertyOptional({
    type: [String],
    description: 'items[].id yang bermasalah (wajib untuk item kurang/rusak/kualitas)',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  itemIds?: string[];

  @ApiProperty({ minLength: 20, maxLength: 500, description: '"Ceritakan kejadiannya"' })
  @IsTrimmedString(20, 500)
  description!: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'publicId foto (purpose REPORT_PHOTO), maks 3; wajib untuk rusak/kualitas',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(3)
  @IsString({ each: true })
  photoPublicIds?: string[];
}

export class MerchantReportDto {
  @ApiProperty({
    enum: MERCHANT_CATEGORIES,
    description: 'M13 (menu habis → POST /merchant/orders/:id/remove-items)',
  })
  @IsIn(MERCHANT_CATEGORIES)
  category!: TicketCategory;

  @ApiPropertyOptional({ maxLength: 500, description: 'Keterangan (opsional)' })
  @IsOptional()
  @IsTrimmedString(1, 500)
  description?: string;
}

export class CourierReportDto {
  @ApiProperty({ enum: COURIER_CATEGORIES, description: 'K07' })
  @IsIn(COURIER_CATEGORIES)
  category!: TicketCategory;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsTrimmedString(1, 500)
  description?: string;

  @ApiPropertyOptional({ description: 'publicId foto bukti (opsional, purpose REPORT_PHOTO)' })
  @IsOptional()
  @IsString()
  photoPublicId?: string;
}

export class AdminTicketsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: TicketStatus })
  @IsOptional()
  @IsIn(Object.values(TicketStatus))
  status?: TicketStatus;

  @ApiPropertyOptional({ enum: TicketCategory })
  @IsOptional()
  @IsIn(Object.values(TicketCategory))
  category?: TicketCategory;

  @ApiPropertyOptional({ enum: TicketPriority })
  @IsOptional()
  @IsIn(Object.values(TicketPriority))
  priority?: TicketPriority;

  @ApiPropertyOptional({ enum: REPORTER_ROLES })
  @IsOptional()
  @IsIn(REPORTER_ROLES)
  reporterRole?: TicketReporterRole;

  @ApiPropertyOptional({
    maxLength: 100,
    description: 'Kode tiket (KND-), kode pesanan/kiriman, atau nama pelapor',
  })
  @IsOptional()
  @IsTrimmedString(1, 100)
  q?: string;

  @ApiPropertyOptional({
    enum: ['true', 'false'],
    description: 'true = hanya yang lewat SLA (belum selesai & slaDueAt < sekarang)',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' || value === true
      ? true
      : value === 'false' || value === false
        ? false
        : value,
  )
  @IsBoolean({ message: 'overdue harus true atau false.' })
  overdue?: boolean;
}

export class EscalateTicketDto {
  @ApiPropertyOptional({ maxLength: 300, description: 'Catatan eskalasi (hanya admin)' })
  @IsOptional()
  @IsTrimmedString(1, 300)
  note?: string;
}

export class ResolveTicketDto {
  @ApiProperty({
    enum: TicketResolution,
    description:
      'Refund (pesanan selesai) / Selesaikan order / Batalkan pesanan / Tanpa tindakan / ' +
      'Ganti kurir (REASSIGN_COURIER: kurir ditugaskan & belum mengambil pesanan)',
  })
  @IsIn(Object.values(TicketResolution))
  action!: TicketResolution;

  @ApiPropertyOptional({ description: 'Nominal refund (wajib untuk REFUND; ≤ refund.maxRefund)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  amount?: number;

  @ApiPropertyOptional({
    enum: RefundFunder,
    description: 'Penanggung refund; kosong = saran sistem',
  })
  @IsOptional()
  @IsIn(Object.values(RefundFunder))
  fundedBy?: RefundFunder;

  @ApiPropertyOptional({ maxLength: 500, description: '"Catatan internal" — hanya admin' })
  @IsOptional()
  @IsTrimmedString(1, 500)
  internalNote?: string;

  @ApiPropertyOptional({ maxLength: 300, description: 'Pesan keputusan untuk pelapor' })
  @IsOptional()
  @IsTrimmedString(1, 300)
  message?: string;
}

const CUID = new ParseCuidPipe();

@ApiTags('laporan kendala')
@ApiBearerAuth('access-token')
@Controller()
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Post('orders/:id/report')
  @Roles('CUSTOMER')
  @ApiOperation({
    summary: '"Laporkan kendala" pesanan makanan (06e) — maks 7 hari setelah selesai',
    description: '409 REPORT_NOT_ALLOWED {reason: NOT_DELIVERED | WINDOW_CLOSED | OPEN_EXISTS}.',
  })
  @ApiCreatedResponse()
  reportOrder(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: CustomerReportDto,
  ) {
    return this.reports.reportAsCustomer(u.id, 'FOOD', id, dto);
  }

  @Post('parcels/:id/report')
  @Roles('CUSTOMER')
  @ApiOperation({ summary: '"Laporkan kendala" kiriman barang' })
  reportParcel(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: CustomerReportDto,
  ) {
    return this.reports.reportAsCustomer(u.id, 'PARCEL', id, dto);
  }

  @Post('merchant/orders/:id/report')
  @Roles('MERCHANT')
  @ApiOperation({ summary: '"Kendala pesanan" warung (M13) → tiket admin' })
  reportAsMerchant(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: MerchantReportDto,
  ) {
    return this.reports.reportAsMerchant(u.id, id, dto);
  }

  @Post('courier/orders/:id/report')
  @Roles('COURIER')
  @ApiOperation({ summary: '"Laporkan kendala" kurir — pesanan makanan (K07)' })
  courierOrder(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: CourierReportDto,
  ) {
    return this.reports.reportAsCourier(u.id, 'FOOD', id, dto);
  }

  @Post('courier/parcels/:id/report')
  @Roles('COURIER')
  @ApiOperation({ summary: '"Laporkan kendala" kurir — kiriman barang (K07)' })
  courierParcel(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: CourierReportDto,
  ) {
    return this.reports.reportAsCourier(u.id, 'PARCEL', id, dto);
  }

  @Get('reports')
  @Roles('CUSTOMER', 'MERCHANT', 'COURIER')
  @ApiOperation({ summary: 'Laporan saya + status & keputusan (06f)' })
  mine(@CurrentUser() u: AuthUser, @Query() q: PaginationQueryDto) {
    return this.reports.listMine(u.id, q);
  }

  @Get('reports/:id')
  @Roles('CUSTOMER', 'MERCHANT', 'COURIER')
  getMine(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string) {
    return this.reports.getMine(u.id, id);
  }
}

@ApiTags('admin / tiket kendala')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin/tickets')
export class AdminTicketsController {
  constructor(private readonly reports: ReportsService) {}

  @Get()
  @ApiOperation({
    summary: 'Antrean tiket (A05) — prioritas & SLA terdekat dulu',
    description:
      'Item: {id, code, category, priority, status, title, reporter{role,name}|null, ' +
      'subject{type,id,code}, slaDueAt, overdue, createdAt, escalatedAt}.',
  })
  list(@Query() q: AdminTicketsQueryDto) {
    return this.reports.adminList(q);
  }

  @Get(':id')
  @ApiOperation({
    summary:
      'Detail tiket: bukti, pesanan, batas refund, penanggung yang disarankan, aksi yang tersedia',
  })
  get(@Param('id', CUID) id: string) {
    return this.reports.adminDetail(id);
  }

  @Post(':id/escalate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Eskalasi tiket (A05) — IN_PROGRESS, prioritas HIGH, SLA dihitung ulang 30 menit',
    description:
      'Hanya dari OPEN/IN_PROGRESS (409 TICKET_INVALID_STATE bila RESOLVED). Audit ' +
      '"ticket.escalate". Respons = detail tiket.',
  })
  escalate(
    @CurrentUser() admin: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: EscalateTicketDto,
  ) {
    return this.reports.escalate(admin.id, id, dto.note);
  }

  @Post(':id/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Keputusan tiket (A05) — refund, selesaikan, ganti kurir, batalkan, atau tanpa tindakan',
    description:
      'Refund tidak boleh melebihi nilai item/pesanan yang tersisa (400 REFUND_EXCEEDS_LIMIT {maxRefund}). ' +
      'Bila saldo mitra penanggung kurang, sisanya ditanggung platform. Tercatat di ledger & audit log. ' +
      'REASSIGN_COURIER: kurir lama dilepas (socket job:cancelled reason REASSIGNED) & dispatch ' +
      'mencari kurir lain tanpa kurir lama. Respons = detail tiket (sama dengan GET :id).',
  })
  resolve(
    @CurrentUser() admin: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: ResolveTicketDto,
  ) {
    return this.reports.resolve(admin.id, id, dto);
  }
}
