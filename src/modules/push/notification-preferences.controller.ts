import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators';
import type { AuthUser } from '@/common/types/auth-user';
import { NotificationPreferencesService } from './notification-preferences.service';
import { NotificationPreferencesResponse, UpdateNotificationPreferencesDto } from './dto/push.dto';

@ApiTags('me')
@ApiBearerAuth('access-token')
@Controller('me/notification-preferences')
export class NotificationPreferencesController {
  constructor(private readonly prefs: NotificationPreferencesService) {}

  @Get()
  @ApiOperation({ summary: 'Preferensi notifikasi push milik sendiri.' })
  @ApiOkResponse({ type: NotificationPreferencesResponse })
  get(@CurrentUser() u: AuthUser): Promise<NotificationPreferencesResponse> {
    return this.prefs.get(u.id);
  }

  @Put()
  @ApiOperation({
    summary: 'Ubah preferensi notifikasi push.',
    description:
      'Event kritis (tawaran order, pesanan baru) tetap dikirim walau kategorinya dimatikan.',
  })
  @ApiOkResponse({ type: NotificationPreferencesResponse })
  update(
    @CurrentUser() u: AuthUser,
    @Body() dto: UpdateNotificationPreferencesDto,
  ): Promise<NotificationPreferencesResponse> {
    return this.prefs.update(u.id, dto);
  }
}
