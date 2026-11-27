import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, Public } from '@/common/decorators';
import type { AuthUser } from '@/common/types/auth-user';
import { OtpSentResponse } from '@/modules/auth/dto/auth.response';
import { CreateBankAccountDto } from '@/modules/bank-accounts/bank-accounts.dto';
import { WorkAreasDto } from '@/modules/couriers/work-areas.dto';
import { UpsertShopDto } from '@/modules/shops/dto/shop.dto';
import { AttachAssetDto, UploadSignatureResponse } from '@/modules/uploads/uploads.dto';
import { UploadsService } from '@/modules/uploads/uploads.service';
import {
  DocumentKindParam,
  PartnerApplicationResponse,
  StartPartnerRegistrationDto,
  StartPartnerRegistrationResponse,
  VehicleDto,
} from '../dto/partner.dto';
import { PartnerApplicationsService } from '../partner-applications.service';
import { REGISTRATION_HEADER } from '../registration-token.service';
import { RegistrationTokenGuard } from '../registration-token.guard';

/**
 * Pendaftaran mitra (09/10). Langkah 1 membuat akun draft & token; langkah 2–4 memakai header
 * `X-Registration-Token`; "Daftar & kirim kode" mengirim OTP → verifikasi via POST /auth/otp/verify.
 */
@ApiTags('mitra / pendaftaran')
@Public()
@Controller('partners/registrations')
export class PartnerRegistrationController {
  constructor(private readonly applications: PartnerApplicationsService) {}

  @Post()
  @ApiOperation({ summary: 'Langkah 1 – akun pemilik/kurir (draft, berlaku 24 jam)' })
  @ApiCreatedResponse({ type: StartPartnerRegistrationResponse })
  start(@Body() dto: StartPartnerRegistrationDto): Promise<StartPartnerRegistrationResponse> {
    return this.applications.start(dto);
  }
}

@ApiTags('mitra / pendaftaran')
@ApiHeader({
  name: REGISTRATION_HEADER,
  required: true,
  description: 'Dari POST /partners/registrations',
})
@Public()
@UseGuards(RegistrationTokenGuard)
@Controller('partners/registrations/current')
export class PartnerDraftController {
  constructor(
    private readonly applications: PartnerApplicationsService,
    private readonly uploads: UploadsService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Isi draft pendaftaran saat ini' })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  get(@CurrentUser() u: AuthUser): Promise<PartnerApplicationResponse> {
    return this.applications.get(u.id);
  }

  @Put('shop')
  @ApiOperation({ summary: 'Langkah 2 merchant – data warung' })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  shop(
    @CurrentUser() u: AuthUser,
    @Body() dto: UpsertShopDto,
  ): Promise<PartnerApplicationResponse> {
    return this.applications.saveShop(u.id, dto);
  }

  @Put('vehicle')
  @ApiOperation({ summary: 'Langkah 2 kurir – kendaraan' })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  vehicle(
    @CurrentUser() u: AuthUser,
    @Body() dto: VehicleDto,
  ): Promise<PartnerApplicationResponse> {
    return this.applications.saveVehicle(u.id, dto);
  }

  @Put('work-areas')
  @ApiOperation({ summary: 'Langkah 3 kurir (10b) – wilayah kerja: 1 utama + maks 2 tambahan' })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  workAreas(
    @CurrentUser() u: AuthUser,
    @Body() dto: WorkAreasDto,
  ): Promise<PartnerApplicationResponse> {
    return this.applications.saveWorkAreas(u.id, dto);
  }

  @Post('uploads/signature')
  @ApiOperation({
    summary: 'Signature unggah dokumen (purpose PARTNER_DOCUMENT, tipe authenticated)',
  })
  @ApiCreatedResponse({ type: UploadSignatureResponse })
  sign(@CurrentUser() u: AuthUser): Promise<UploadSignatureResponse> {
    return this.uploads.createSignature(u, 'PARTNER_DOCUMENT', { registration: true });
  }

  @Put('documents/:kind')
  @ApiOperation({ summary: 'Langkah 3 – tempel dokumen yang sudah diunggah' })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  document(
    @CurrentUser() u: AuthUser,
    @Param() p: DocumentKindParam,
    @Body() dto: AttachAssetDto,
  ): Promise<PartnerApplicationResponse> {
    return this.applications.saveDocument(u.id, p.kind, dto.publicId);
  }

  @Put('bank-account')
  @ApiOperation({ summary: 'Langkah 4 – rekening pencairan (nama pemilik = nama akun)' })
  @ApiOkResponse({ type: PartnerApplicationResponse })
  bank(
    @CurrentUser() u: AuthUser,
    @Body() dto: CreateBankAccountDto,
  ): Promise<PartnerApplicationResponse> {
    return this.applications.saveBankAccount(u.id, dto);
  }

  @Post('submit')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: '"Daftar & kirim kode" — kirim untuk ditinjau + OTP ke email',
    description:
      '400 APPLICATION_INCOMPLETE {missing} bila ada data/dokumen wajib yang belum diisi.',
  })
  @ApiAcceptedResponse({ type: OtpSentResponse })
  submit(@CurrentUser() u: AuthUser): Promise<OtpSentResponse> {
    return this.applications.submit(u.id);
  }
}
