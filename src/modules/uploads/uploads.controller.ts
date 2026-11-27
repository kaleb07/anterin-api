import { Body, Controller, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators';
import type { AuthUser } from '@/common/types/auth-user';
import { CreateUploadSignatureDto, UploadSignatureResponse } from './uploads.dto';
import { UploadsService } from './uploads.service';

@ApiTags('uploads')
@ApiBearerAuth('access-token')
@Controller('uploads')
export class UploadsController {
  constructor(private readonly uploads: UploadsService) {}

  @Post('signature')
  @ApiOperation({
    summary: 'Signature unggah langsung ke Cloudinary (per purpose & role)',
    description:
      'FE mengunggah ke `uploadUrl` dengan `params` + `api_key` + `signature`, lalu mengirim ' +
      '`publicId` ke endpoint domain. Berkas yang tidak dipakai > 24 jam dihapus otomatis.',
  })
  @ApiCreatedResponse({ type: UploadSignatureResponse })
  sign(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateUploadSignatureDto,
  ): Promise<UploadSignatureResponse> {
    return this.uploads.createSignature(user, dto.purpose);
  }
}
