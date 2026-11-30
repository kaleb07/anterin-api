import { Controller, Get, Param } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@/common/decorators';
import { PublicTrackingResponse } from '@/modules/parcels/dto/parcel.dto';
import { TrackingService } from './tracking.service';

/**
 * Halaman lacak penerima. Ada di modul tracking (bukan parcels) karena butuh posisi kurir & ETA
 * live dari Redis; TrackingModule sudah bergantung ke ParcelsModule, bukan sebaliknya.
 */
@ApiTags('lacak publik')
@Controller('track')
export class PublicTrackingController {
  constructor(private readonly tracking: TrackingService) {}

  @Public()
  @Get(':token')
  @ApiOperation({
    summary: 'Halaman lacak untuk penerima (tanpa login) — status, kurir, PIN, peta live',
    description:
      'Token dari `trackingUrl` pengirim. Token salah/kedaluwarsa → 404. ' +
      '`courierLocation`, `route` & `etaMinutes` hanya terisi saat paket dibawa (PICKED_UP/IN_TRANSIT); ' +
      'tanpa titik jemput & nomor HP. Disarankan polling ±10 dtk selama aktif (batas 60/menit/IP).',
  })
  @ApiOkResponse({ type: PublicTrackingResponse })
  track(@Param('token') token: string): Promise<PublicTrackingResponse> {
    return this.tracking.publicTracking(token);
  }
}
