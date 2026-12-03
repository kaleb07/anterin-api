import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators';
import type { AuthUser } from '@/common/types/auth-user';
import { UpdateMeDto } from './dto/update-me.dto';
import { UserResponse } from './dto/user.response';
import { UsersService } from './users.service';

@ApiTags('me')
@ApiBearerAuth('access-token')
@Controller('me')
export class MeController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'Profil user yang sedang login (layar 12)' })
  @ApiOkResponse({ type: UserResponse })
  async me(@CurrentUser() user: AuthUser): Promise<UserResponse> {
    return this.users.toResponse(await this.users.getActive(user.id));
  }

  @Patch()
  @ApiOperation({
    summary: 'Ubah nama / nomor HP / foto profil (layar 12b). Email lewat /me/email-change.',
    description:
      'Foto profil: minta signature POST /uploads/signature {purpose: AVATAR}, unggah ke Cloudinary, ' +
      'lalu kirim avatarPublicId di sini (null = hapus). Semua peran, termasuk admin.',
  })
  @ApiOkResponse({ type: UserResponse })
  async update(@CurrentUser() user: AuthUser, @Body() dto: UpdateMeDto): Promise<UserResponse> {
    return this.users.toResponse(await this.users.updateProfile(user.id, dto));
  }
}
