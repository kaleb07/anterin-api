import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Public } from '@/common/decorators';
import { ServiceAreasService } from './service-areas.service';

export class AreaServicesResponse {
  @ApiProperty() food!: boolean;
  @ApiProperty() parcel!: boolean;
}

export class ServiceAreaResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'Coblong' }) name!: string;
  @ApiProperty({ example: 'Bandung' }) city!: string;
  @ApiProperty({
    type: AreaServicesResponse,
    description: '"Makanan & kirim barang" / "Makanan saja"',
  })
  services!: AreaServicesResponse;
  @ApiProperty({ example: 31, description: 'Kurir aktif di area ini' }) courierCount!: number;
  @ApiProperty({ description: 'Badge "Butuh kurir"' }) needsCouriers!: boolean;
}

@ApiTags('areas')
@Controller('areas')
export class ServiceAreasController {
  constructor(private readonly areas: ServiceAreasService) {}

  @Public()
  @Get()
  @ApiOperation({
    summary: 'Area aktif (01d "Area belum tersedia", pilihan wilayah kerja kurir 10b/K14)',
  })
  @ApiOkResponse({ type: [ServiceAreaResponse] })
  list(): Promise<ServiceAreaResponse[]> {
    return this.areas.listActiveWithStats();
  }
}
