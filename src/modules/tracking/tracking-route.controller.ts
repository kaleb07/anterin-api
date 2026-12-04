import { Controller, Get, Param, ParseEnumPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle, seconds } from '@nestjs/throttler';
import { CurrentUser } from '@/common/decorators';
import type { AuthUser } from '@/common/types/auth-user';
import { TrackingService } from './tracking.service';

enum RouteJobType {
  FOOD = 'FOOD',
  PARCEL = 'PARCEL',
}

export class SuggestedRouteResponse {
  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Google encoded polyline (presisi 5). null = tanpa rute jalan (mode estimasi tanpa server key, job selesai/batal)',
  })
  polyline!: string | null;

  @ApiProperty({ enum: ['COURIER', 'PICKUP'], description: 'Titik awal rute' })
  from!: 'COURIER' | 'PICKUP';

  @ApiProperty({ enum: ['PICKUP', 'DROP'], description: 'Titik akhir rute' })
  target!: 'PICKUP' | 'DROP';

  @ApiProperty({ enum: ['ROUTES_API', 'ESTIMATE', 'NONE'] })
  source!: 'ROUTES_API' | 'ESTIMATE' | 'NONE';
}

/**
 * Saran rute jalan untuk peta lacak pesanan/kiriman. Dihitung di server (Routes API + cache) agar
 * browser tidak memanggil API rute sendiri (Directions Service lama tidak aktif; kuota terkontrol).
 */
@ApiTags('lacak')
@ApiBearerAuth('access-token')
@Controller('tracking')
export class TrackingRouteController {
  constructor(private readonly tracking: TrackingService) {}

  @Get(':type/:id/route')
  @Throttle({ default: { limit: 30, ttl: seconds(60) } })
  @ApiOperation({
    summary: 'Saran rute peta lacak (pelanggan, warung, kurir yang ditugaskan)',
    description:
      'Kurir → target (jemput/antar) bila lokasi kurir ada; sebelum itu jemput → antar. ' +
      'Bukan pihak job / tidak ditemukan → 404. Disarankan dipanggil ulang bila kurir bergeser jauh.',
  })
  @ApiOkResponse({ type: SuggestedRouteResponse })
  route(
    @CurrentUser() user: AuthUser,
    @Param('type', new ParseEnumPipe(RouteJobType)) type: RouteJobType,
    @Param('id') id: string,
  ): Promise<SuggestedRouteResponse> {
    return this.tracking.suggestedRoute(user, type, id);
  }
}
