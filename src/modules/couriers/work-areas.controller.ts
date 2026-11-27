import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '@/common/decorators';
import type { AuthUser } from '@/common/types/auth-user';
import { WorkAreasDto, WorkAreasResponse } from './work-areas.dto';
import { WorkAreasService } from './work-areas.service';

@ApiTags('kurir / wilayah kerja')
@ApiBearerAuth('access-token')
@Roles('COURIER')
@Controller('courier/work-areas')
export class WorkAreasController {
  constructor(private readonly workAreas: WorkAreasService) {}

  @Get()
  @ApiOperation({ summary: 'Wilayah kerja saat ini + daftar area aktif (K14)' })
  @ApiOkResponse({ type: WorkAreasResponse })
  get(@CurrentUser() u: AuthUser): Promise<WorkAreasResponse> {
    return this.workAreas.get(u.id);
  }

  @Put()
  @ApiOperation({
    summary: '"Simpan wilayah kerja" — 1 utama + maks 2 tambahan',
    description: 'Order yang sedang berjalan tidak terpengaruh. Perubahan dicatat di audit log.',
  })
  @ApiOkResponse({ type: WorkAreasResponse })
  set(@CurrentUser() u: AuthUser, @Body() dto: WorkAreasDto): Promise<WorkAreasResponse> {
    return this.workAreas.set(u.id, dto);
  }
}
