import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  IsBoolean,
  IsDefined,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MinLength,
  Min,
} from 'class-validator';
import { CurrentUser, Roles } from '@/common/decorators';
import { PaginationQueryDto } from '@/common/dto/pagination.dto';
import { IdempotencyInterceptor } from '@/common/interceptors/idempotency.interceptor';
import { ParseCuidPipe } from '@/common/pipes/parse-cuid.pipe';
import type { AuthUser } from '@/common/types/auth-user';
import { IsTrimmedString } from '@/common/validators';
import { OtpPurpose, UserRole, UserStatus } from '@/infrastructure/prisma/generated/enums';
import { AdminDashboardService } from './admin-dashboard.service';
import { AdminOrdersService, type StatusGroup } from './admin-orders.service';
import { AdminSettingsService } from './admin-settings.service';
import { AdminUsersService } from './admin-users.service';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CUID = new ParseCuidPipe();

export class AdminUsersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Nama, email, atau no. HP' })
  @IsOptional()
  @IsTrimmedString(1, 100)
  q?: string;

  @ApiPropertyOptional({ enum: UserRole })
  @IsOptional()
  @IsIn(Object.values(UserRole))
  role?: UserRole;

  @ApiPropertyOptional({ enum: UserStatus })
  @IsOptional()
  @IsIn(Object.values(UserStatus))
  status?: UserStatus;
}

export class ReasonDto {
  @ApiProperty({ example: 'Laporan penipuan berulang' })
  @IsTrimmedString(5, 200)
  reason!: string;
}

export class OptionalReasonDto {
  @ApiPropertyOptional() @IsOptional() @IsTrimmedString(1, 200) reason?: string;
}

export class AdjustBalanceDto {
  @ApiProperty({ enum: ['CREDIT', 'DEBIT'], description: '"+ Tambah" / "− Kurangi"' })
  @IsIn(['CREDIT', 'DEBIT'])
  direction!: 'CREDIT' | 'DEBIT';

  @ApiProperty({ example: 16000 })
  @IsInt()
  @Min(1)
  @Max(10_000_000)
  amount!: number;

  @ApiProperty({ example: 'Refund tiket KND-0918', description: 'Wajib — tercatat di audit log' })
  @IsTrimmedString(5, 200)
  reason!: string;

  @ApiPropertyOptional({
    enum: ['PLATFORM', 'ADMIN_BANK'],
    description:
      'Lawan akun: komisi platform (default) atau kas bank admin (koreksi transfer nyata)',
  })
  @IsOptional()
  @IsIn(['PLATFORM', 'ADMIN_BANK'])
  counterAccount?: 'PLATFORM' | 'ADMIN_BANK';
}

const OTP_BYPASS = [OtpPurpose.VERIFY_EMAIL, OtpPurpose.RESET_PASSWORD] as const;

export class AdminIssueOtpDto {
  @ApiProperty({
    enum: OTP_BYPASS,
    description: 'VERIFY_EMAIL (user belum verifikasi) atau RESET_PASSWORD',
  })
  @IsIn(OTP_BYPASS)
  purpose!: (typeof OTP_BYPASS)[number];

  @ApiPropertyOptional({
    default: false,
    description: 'true = kirim ulang kode ke email user juga; false = hanya tampilkan ke admin',
  })
  @IsOptional()
  @IsBoolean()
  sendEmail?: boolean;
}

export class AdminOtpResponse {
  @ApiProperty({ example: '482913', description: 'Kode OTP baru (tampilkan ke admin)' })
  code!: string;
  @ApiProperty({ example: 'user@contoh.id' }) email!: string;
  @ApiProperty({ enum: OTP_BYPASS }) purpose!: (typeof OTP_BYPASS)[number];
  @ApiProperty({ example: 600 }) expiresInSec!: number;
  @ApiProperty({ description: 'true bila kode juga dikirim ke email user' }) sent!: boolean;
}

export class AdminOrdersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ['FOOD', 'PARCEL'] }) @IsOptional() @IsIn(['FOOD', 'PARCEL']) type?:
    'FOOD' | 'PARCEL';

  @ApiPropertyOptional({ enum: ['ACTIVE', 'DONE', 'CANCELLED'] })
  @IsOptional()
  @IsIn(['ACTIVE', 'DONE', 'CANCELLED'])
  status?: StatusGroup;

  @ApiPropertyOptional({ description: 'Kode pesanan, nama, atau no. HP pelanggan' })
  @IsOptional()
  @IsTrimmedString(1, 100)
  q?: string;

  @ApiPropertyOptional({ example: '2026-11-01', description: 'Tanggal WIB (inklusif)' })
  @IsOptional()
  @Matches(DATE)
  from?: string;

  @ApiPropertyOptional({ example: '2026-11-30' }) @IsOptional() @Matches(DATE) to?: string;
}

export class AuditQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() actorId?: string;
  @ApiPropertyOptional({ example: 'setting' }) @IsOptional() @IsString() entityType?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() entityId?: string;
  @ApiPropertyOptional({ example: 'settings.', description: 'Awalan aksi' })
  @IsOptional()
  @IsString()
  action?: string;
}

export class SearchQueryDto {
  @ApiProperty({ description: 'Min. 2 karakter' })
  @IsString()
  @MinLength(2)
  q!: string;
}

export class UpdateSettingDto {
  @ApiProperty({ description: 'Nilai lengkap kelompok pengaturan (lihat GET /admin/settings)' })
  @IsDefined()
  value!: unknown;
}

@ApiTags('admin / ringkasan & pencarian')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly dashboard: AdminDashboardService,
    private readonly orders: AdminOrdersService,
    private readonly settings: AdminSettingsService,
  ) {}

  @Get('dashboard')
  @ApiOperation({
    summary: 'Ringkasan (A01): KPI hari ini, perlu tindakan, grafik 7 hari, sebaran, aktivitas',
  })
  summary() {
    return this.dashboard.summary();
  }

  @Get('search')
  @ApiOperation({ summary: 'Cari kode pesanan, nama, email, atau no. HP' })
  search(@Query() q: SearchQueryDto) {
    return this.orders.search(q.q);
  }

  @Get('audit-logs')
  @ApiOperation({ summary: 'Audit log aksi admin (siapa, apa, sebelum/sesudah)' })
  audit(@Query() q: AuditQueryDto) {
    return this.settings.auditLogs(q);
  }
}

@ApiTags('admin / pengaturan')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin/settings')
export class AdminSettingsController {
  constructor(private readonly settings: AdminSettingsService) {}

  @Get()
  @ApiOperation({ summary: 'Pengaturan (A09) + terakhir diubah oleh siapa' })
  all() {
    return this.settings.all();
  }

  @Put(':key')
  @ApiOperation({
    summary: 'Simpan satu kelompok pengaturan (berlaku untuk pesanan baru, tercatat di audit log)',
    description:
      'Key: pricing.food, pricing.parcel, finance.fees, finance.adminBank, finance.limits, operations.timeouts.',
  })
  update(@CurrentUser() u: AuthUser, @Param('key') key: string, @Body() dto: UpdateSettingDto) {
    return this.settings.update(u.id, key, dto.value);
  }
}

@ApiTags('admin / pengguna')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin/users')
export class AdminUsersController {
  constructor(private readonly users: AdminUsersService) {}

  @Get()
  @ApiOperation({ summary: 'Pengguna (A07)' })
  list(@Query() q: AdminUsersQueryDto) {
    return this.users.list(q);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Detail pengguna: saldo, aktivitas, terakhir aktif' })
  detail(@Param('id', CUID) id: string) {
    return this.users.detail(id);
  }

  @Post(':id/suspend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '"Tangguhkan akun" — sesi dicabut seketika (audit log)' })
  suspend(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string, @Body() dto: ReasonDto) {
    return this.users.suspend(u.id, id, dto.reason);
  }

  @Post(':id/activate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Aktifkan kembali (audit log)' })
  activate(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: OptionalReasonDto,
  ) {
    return this.users.activate(u.id, id, dto.reason);
  }

  @Post(':id/balance-adjustments')
  @UseInterceptors(IdempotencyInterceptor)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary:
      '"Penyesuaian saldo manual" — hanya koreksi, wajib alasan; jurnal ADJUSTMENT + audit log',
    description: '409 INSUFFICIENT_BALANCE bila pengurangan melebihi saldo tersedia.',
  })
  adjust(@CurrentUser() u: AuthUser, @Param('id', CUID) id: string, @Body() dto: AdjustBalanceDto) {
    return this.users.adjustBalance(u.id, id, dto);
  }

  @Post(':id/otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      '"Kirim OTP manual" — buat kode baru, tampilkan ke admin, opsional kirim ke email user',
    description:
      'Untuk kondisi email user tidak sampai. Membuat kode baru (kode lama tidak berlaku), ' +
      'melewati cooldown/kuota, tercatat di audit log. Hanya VERIFY_EMAIL & RESET_PASSWORD.',
  })
  @ApiOkResponse({ type: AdminOtpResponse })
  issueOtp(
    @CurrentUser() u: AuthUser,
    @Param('id', CUID) id: string,
    @Body() dto: AdminIssueOtpDto,
  ) {
    return this.users.issueOtp(u.id, id, dto.purpose, dto.sendEmail ?? false);
  }
}

@ApiTags('admin / pesanan')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin/orders')
export class AdminOrdersController {
  constructor(private readonly orders: AdminOrdersService) {}

  @Get()
  @ApiOperation({ summary: 'Pesanan (A06): makanan & kirim barang' })
  list(@Query() q: AdminOrdersQueryDto) {
    return this.orders.list(q);
  }

  @Get(':type/:id')
  @ApiOperation({ summary: 'Detail: timeline, aliran dana, jurnal ledger, tiket' })
  detail(@Param('type') type: string, @Param('id', CUID) id: string) {
    return this.orders.detail(type.toUpperCase() === 'PARCEL' ? 'PARCEL' : 'FOOD', id);
  }
}
