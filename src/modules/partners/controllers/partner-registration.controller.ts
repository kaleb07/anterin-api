import { Body, Controller, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@/common/decorators';
import { OtpSentResponse } from '@/modules/auth/dto/auth.response';
import { StartPartnerRegistrationDto } from '../dto/partner.dto';
import { PartnerApplicationsService } from '../partner-applications.service';

/**
 * Pendaftaran mitra (09/10) = akun saja, sama seperti pelanggan: OTP dikirim → verifikasi lewat
 * POST /auth/otp/verify → langsung masuk. Data warung/kendaraan/wilayah kerja/dokumen/rekening
 * dilengkapi setelah masuk lewat /partners/me/application lalu "Kirim untuk ditinjau".
 */
@ApiTags('mitra / pendaftaran')
@Public()
@Controller('partners/registrations')
export class PartnerRegistrationController {
  constructor(private readonly applications: PartnerApplicationsService) {}

  @Post()
  @ApiOperation({
    summary: 'Daftar merchant/kurir (akun saja) → kode OTP dikirim ke email',
    description:
      'Membuat akun UNVERIFIED + pendaftaran mitra DRAFT. Verifikasi: POST /auth/otp/verify → akun aktif & langsung masuk; respons login memuat `user.applicationStatus` = DRAFT.',
  })
  @ApiCreatedResponse({ type: OtpSentResponse })
  register(@Body() dto: StartPartnerRegistrationDto): Promise<OtpSentResponse> {
    return this.applications.register(dto);
  }
}
