import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators';
import type { AuthUser } from '@/common/types/auth-user';
import { PushDevicesService } from './push-devices.service';
import { DeviceResponse, RegisterDeviceDto } from './dto/push.dto';

@ApiTags('push')
@ApiBearerAuth('access-token')
@Controller('push/devices')
export class PushController {
  constructor(private readonly devices: PushDevicesService) {}

  @Get()
  @ApiOperation({ summary: 'Daftar perangkat push milik sendiri (token tersamar).' })
  @ApiOkResponse({ type: [DeviceResponse] })
  list(@CurrentUser() u: AuthUser): Promise<DeviceResponse[]> {
    return this.devices.list(u.id);
  }

  @Post()
  @ApiOperation({
    summary: 'Daftarkan/segarkan token FCM. Token yang sama berpindah ke user yang login.',
    description: 'Batas 5 perangkat aktif per user; yang terlama dicabut otomatis.',
  })
  @ApiOkResponse({ type: DeviceResponse })
  register(
    @CurrentUser() u: AuthUser,
    @Body() dto: RegisterDeviceDto,
    @Headers('user-agent') ua?: string,
  ): Promise<DeviceResponse> {
    return this.devices.register(u.id, {
      token: dto.token,
      platform: dto.platform,
      userAgent: dto.userAgent ?? ua ?? null,
    });
  }

  @Delete('id/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Cabut perangkat lain dari daftar (pakai id dari GET). Idempoten.',
  })
  @ApiNoContentResponse()
  async removeById(@CurrentUser() u: AuthUser, @Param('id') id: string): Promise<void> {
    await this.devices.removeById(u.id, id);
  }

  @Delete(':token')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Cabut token perangkat ini (saat keluar). Idempoten.' })
  @ApiNoContentResponse()
  async remove(@CurrentUser() u: AuthUser, @Param('token') token: string): Promise<void> {
    await this.devices.remove(u.id, token);
  }
}
