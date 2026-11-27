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
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '@/common/decorators';
import { ParseCuidPipe } from '@/common/pipes/parse-cuid.pipe';
import type { AuthUser } from '@/common/types/auth-user';
import { CreateBankAccountDto } from '@/modules/bank-accounts/bank-accounts.dto';
import { UpsertShopDto } from '@/modules/shops/dto/shop.dto';
import { AttachAssetDto } from '@/modules/uploads/uploads.dto';
import {
  AdminApplicationDetailResponse,
  ApplicationListItemResponse,
  DocumentKindParam,
  ListApplicationsQueryDto,
  PartnerApplicationResponse,
  ReviewApplicationDto,
  VehicleDto,
} from '../dto/partner.dto';
import { PartnerApplicationsService } from '../partner-applications.service';
import { PartnerReviewService } from '../partner-review.service';
import type { Paginated } from '@/common/dto/pagination.dto';

/** Mitra yang sudah login: status pendaftaran (M14/M15/K10/K11) & perbaikan data. */
@ApiTags('mitra / status pendaftaran')
@ApiBearerAuth('access-token')
@Roles('MERCHANT', 'COURIER')
@Controller('partners/me/application')
export class PartnerApplicationController {
  constructor(private readonly applications: PartnerApplicationsService) {}

  @Get()
  @ApiOperation({ summary: 'Status pendaftaran + linimasa + item yang perlu diperbaiki' })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  get(@CurrentUser() u: AuthUser): Promise<PartnerApplicationResponse> {
    return this.applications.get(u.id);
  }

  @Put('shop')
  @ApiOperation({ summary: '"Perbaiki titik" / data warung (hanya bila ditandai)' })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  shop(
    @CurrentUser() u: AuthUser,
    @Body() dto: UpsertShopDto,
  ): Promise<PartnerApplicationResponse> {
    return this.applications.saveShop(u.id, dto);
  }

  @Put('vehicle')
  @ApiOperation({ summary: 'Perbaiki data kendaraan (hanya bila ditandai)' })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  vehicle(
    @CurrentUser() u: AuthUser,
    @Body() dto: VehicleDto,
  ): Promise<PartnerApplicationResponse> {
    return this.applications.saveVehicle(u.id, dto);
  }

  @Put('documents/:kind')
  @ApiOperation({
    summary: '"Unggah ulang" dokumen yang ditandai (unggah via POST /uploads/signature)',
  })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  document(
    @CurrentUser() u: AuthUser,
    @Param() p: DocumentKindParam,
    @Body() dto: AttachAssetDto,
  ): Promise<PartnerApplicationResponse> {
    return this.applications.saveDocument(u.id, p.kind, dto.publicId);
  }

  @Put('bank-account')
  @ApiOperation({ summary: 'Ganti rekening pencairan (hanya bila ditandai)' })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  bank(
    @CurrentUser() u: AuthUser,
    @Body() dto: CreateBankAccountDto,
  ): Promise<PartnerApplicationResponse> {
    return this.applications.saveBankAccount(u.id, dto);
  }

  @Post('resubmit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '"Kirim ulang untuk ditinjau"' })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  resubmit(@CurrentUser() u: AuthUser): Promise<PartnerApplicationResponse> {
    return this.applications.resubmit(u.id);
  }
}

/** Admin A02 – verifikasi mitra. */
@ApiTags('admin / verifikasi mitra')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin/partner-applications')
export class AdminPartnerApplicationsController {
  constructor(private readonly review: PartnerReviewService) {}

  @Get()
  @ApiOperation({ summary: 'Antrean pendaftar (default status REVIEW, terlama dulu)' })
  list(@Query() q: ListApplicationsQueryDto): Promise<Paginated<ApplicationListItemResponse>> {
    return this.review.list(q);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Detail pendaftar + URL dokumen privat (berlaku 10 menit)' })
  @ApiOkResponse({ type: AdminApplicationDetailResponse })
  detail(@Param('id', ParseCuidPipe) id: string): Promise<AdminApplicationDetailResponse> {
    return this.review.detail(id);
  }

  @Post(':id/review')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Nilai item (Sesuai/Tidak sesuai + alasan) → "Setujui & aktifkan" / "Minta perbaikan"',
    description: 'Mengirim email ke pendaftar dan mencatat audit log.',
  })
  @ApiOkResponse({ type: AdminApplicationDetailResponse })
  decide(
    @CurrentUser() admin: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: ReviewApplicationDto,
  ): Promise<AdminApplicationDetailResponse> {
    return this.review.review(admin.id, id, dto);
  }
}
