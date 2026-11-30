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
  @ApiOperation({ summary: 'Ubah nama / nomor HP (layar 12b). Email lewat /me/email-change.' })
  @ApiOkResponse({ type: UserResponse })
  async update(@CurrentUser() user: AuthUser, @Body() dto: UpdateMeDto): Promise<UserResponse> {
    return this.users.toResponse(await this.users.updateProfile(user.id, dto));
  }
}
