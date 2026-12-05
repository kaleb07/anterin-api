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
import { WorkAreasDto } from '@/modules/couriers/work-areas.dto';
import {
  AdminShopLocationDto,
  UpdateShopProfileDto,
  UpsertShopDto,
} from '@/modules/shops/dto/shop.dto';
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

/**
 * Mitra yang sudah login: "Lengkapi data" selama DRAFT (semua item bisa diisi, tiap langkah
 * tersimpan sendiri) → "Kirim untuk ditinjau"; status pendaftaran (M14/M15/K10/K11) & perbaikan
 * item yang ditandai admin (NEEDS_FIX). Unggah dokumen: POST /uploads/signature (PARTNER_DOCUMENT).
 */
@ApiTags('mitra / pendaftaran')
@ApiBearerAuth('access-token')
@Roles('MERCHANT', 'COURIER')
@Controller('partners/me/application')
export class PartnerApplicationController {
  constructor(private readonly applications: PartnerApplicationsService) {}

  @Get()
  @ApiOperation({
    summary: 'Status pendaftaran + item/checklist (`missing`) + item yang perlu diperbaiki',
  })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  get(@CurrentUser() u: AuthUser): Promise<PartnerApplicationResponse> {
    return this.applications.get(u.id);
  }

  @Put('shop')
  @ApiOperation({ summary: 'Data warung & titik lokasi (DRAFT, atau bila ditandai perbaikan)' })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  shop(
    @CurrentUser() u: AuthUser,
    @Body() dto: UpsertShopDto,
  ): Promise<PartnerApplicationResponse> {
    return this.applications.saveShop(u.id, dto);
  }

  @Put('vehicle')
  @ApiOperation({ summary: 'Data kendaraan kurir (DRAFT, atau bila ditandai perbaikan)' })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  vehicle(
    @CurrentUser() u: AuthUser,
    @Body() dto: VehicleDto,
  ): Promise<PartnerApplicationResponse> {
    return this.applications.saveVehicle(u.id, dto);
  }

  @Put('work-areas')
  @ApiOperation({
    summary: 'Wilayah kerja kurir (10b): 1 utama + maks 2 tambahan',
    description: 'Sama dengan PUT /courier/work-areas; bisa diganti kapan saja.',
  })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  workAreas(
    @CurrentUser() u: AuthUser,
    @Body() dto: WorkAreasDto,
  ): Promise<PartnerApplicationResponse> {
    return this.applications.saveWorkAreas(u.id, dto);
  }

  @Put('documents/:kind')
  @ApiOperation({
    summary: 'Tempel dokumen yang sudah diunggah (DRAFT, atau "Unggah ulang" bila ditandai)',
    description: 'Unggah dulu lewat POST /uploads/signature dengan purpose PARTNER_DOCUMENT.',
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
  @ApiOperation({
    summary: 'Rekening pencairan (DRAFT, atau bila ditandai perbaikan; nama pemilik = nama akun)',
  })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  bank(
    @CurrentUser() u: AuthUser,
    @Body() dto: CreateBankAccountDto,
  ): Promise<PartnerApplicationResponse> {
    return this.applications.saveBankAccount(u.id, dto);
  }

  @Post('submit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '"Kirim untuk ditinjau" (DRAFT → REVIEW)',
    description:
      '400 APPLICATION_INCOMPLETE {missing} bila ada data/dokumen wajib yang belum diisi; 409 APPLICATION_NOT_EDITABLE bila bukan DRAFT.',
  })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  submit(@CurrentUser() u: AuthUser): Promise<PartnerApplicationResponse> {
    return this.applications.submit(u.id);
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

  @Post(':id/documents/:kind/signature')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Signature unggah dokumen atas nama pendaftar (admin mengganti dokumen)',
    description: 'Berkas dimiliki pendaftar; lampirkan lewat PUT :id/documents/:kind.',
  })
  documentSignature(
    @CurrentUser() admin: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Param() p: DocumentKindParam,
  ) {
    return this.review.documentSignature(admin.id, id, p.kind);
  }

  @Put(':id/documents/:kind')
  @ApiOperation({
    summary: 'Ganti dokumen pendaftar (admin) → item langsung "Sesuai"',
    description: 'publicId dari signature admin. Tercatat di audit log.',
  })
  @ApiOkResponse({ type: AdminApplicationDetailResponse })
  replaceDocument(
    @CurrentUser() admin: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Param() p: DocumentKindParam,
    @Body() dto: AttachAssetDto,
  ): Promise<AdminApplicationDetailResponse> {
    return this.review.replaceDocument(admin.id, id, p.kind, dto.publicId);
  }

  @Put(':id/shop-data')
  @ApiOperation({
    summary: 'Ubah data warung pendaftar (nama, telepon, deskripsi, kategori) → item "Sesuai"',
  })
  @ApiOkResponse({ type: AdminApplicationDetailResponse })
  updateShopData(
    @CurrentUser() admin: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: UpdateShopProfileDto,
  ): Promise<AdminApplicationDetailResponse> {
    return this.review.updateShopData(admin.id, id, dto);
  }

  @Put(':id/vehicle')
  @ApiOperation({ summary: 'Ubah data kendaraan pendaftar kurir → item "Sesuai"' })
  @ApiOkResponse({ type: AdminApplicationDetailResponse })
  updateVehicle(
    @CurrentUser() admin: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: VehicleDto,
  ): Promise<AdminApplicationDetailResponse> {
    return this.review.updateVehicle(admin.id, id, dto);
  }

  @Put(':id/shop-location')
  @ApiOperation({
    summary: 'Perbarui alamat & titik lokasi warung (admin)',
    description:
      'Untuk pendaftar warung yang sudah mengisi data warung. Bukan warung → 409 REVIEW_INVALID. ' +
      'Tercatat di audit log (shop.location_update).',
  })
  @ApiOkResponse({ type: AdminApplicationDetailResponse })
  updateShopLocation(
    @CurrentUser() admin: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: AdminShopLocationDto,
  ): Promise<AdminApplicationDetailResponse> {
    return this.review.updateShopLocation(admin.id, id, dto);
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
