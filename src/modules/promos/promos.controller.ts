import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, Roles } from '@/common/decorators';
import { ParseCuidPipe } from '@/common/pipes/parse-cuid.pipe';
import type { AuthUser } from '@/common/types/auth-user';
import {
  PromoResponse,
  SetPromoActiveDto,
  UpsertDeliveryPromoDto,
  UpsertShopPromoDto,
} from './dto/promo.dto';
import { PromosService } from './promos.service';

/** M06 – promo warung (biaya diskon ditanggung warung). */
@ApiTags('merchant / promo')
@ApiBearerAuth('access-token')
@Roles('MERCHANT')
@Controller('merchant/promos')
export class MerchantPromosController {
  constructor(private readonly promos: PromosService) {}

  @Get()
  @ApiOperation({ summary: 'Daftar promo warung (aktif, draf, nonaktif) + pemakaian' })
  @ApiOkResponse({ type: [PromoResponse] })
  list(@CurrentUser() u: AuthUser): Promise<PromoResponse[]> {
    return this.promos.listForMerchant(u.id);
  }

  @Post()
  @ApiOperation({
    summary: 'Buat promo: Persen / Potongan / Harga spesial',
    description:
      '`publish: true` = "Terbitkan promo", selain itu "Simpan draf". 400 PROMO_INVALID {field, messages}.',
  })
  @ApiCreatedResponse({ type: PromoResponse })
  create(@CurrentUser() u: AuthUser, @Body() dto: UpsertShopPromoDto): Promise<PromoResponse> {
    return this.promos.createShopPromo(u.id, dto);
  }

  @Get(':id')
  @ApiOkResponse({ type: PromoResponse })
  get(@CurrentUser() u: AuthUser, @Param('id', ParseCuidPipe) id: string): Promise<PromoResponse> {
    return this.promos.getShopPromo(u.id, id);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Ubah promo (jenis tidak bisa diubah)' })
  @ApiOkResponse({ type: PromoResponse })
  update(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: UpsertShopPromoDto,
  ): Promise<PromoResponse> {
    return this.promos.updateShopPromo(u.id, id, dto);
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Terbitkan draf' })
  @ApiOkResponse({ type: PromoResponse })
  publish(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
  ): Promise<PromoResponse> {
    return this.promos.publishShopPromo(u.id, id);
  }

  @Patch(':id/active')
  @ApiOperation({ summary: 'Toggle aktif/nonaktif' })
  @ApiOkResponse({ type: PromoResponse })
  setActive(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: SetPromoActiveDto,
  ): Promise<PromoResponse> {
    return this.promos.setShopPromoActive(u.id, id, dto.active);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Hapus promo yang belum pernah dipakai (409 PROMO_IN_USE)' })
  @ApiNoContentResponse()
  remove(@CurrentUser() u: AuthUser, @Param('id', ParseCuidPipe) id: string): Promise<void> {
    return this.promos.deleteShopPromo(u.id, id);
  }
}

/** Admin – promo platform potongan ongkir (biaya ditanggung platform). Semua aksi tercatat di audit. */
@ApiTags('admin / promo')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin/promos')
export class AdminPromosController {
  constructor(private readonly promos: PromosService) {}

  @Get()
  @ApiOkResponse({ type: [PromoResponse] })
  list(): Promise<PromoResponse[]> {
    return this.promos.listPlatform();
  }

  @Post()
  @ApiOperation({ summary: 'Buat promo potongan ongkir' })
  @ApiCreatedResponse({ type: PromoResponse })
  create(@CurrentUser() u: AuthUser, @Body() dto: UpsertDeliveryPromoDto): Promise<PromoResponse> {
    return this.promos.createPlatform(u.id, dto);
  }

  @Put(':id')
  @ApiOkResponse({ type: PromoResponse })
  update(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: UpsertDeliveryPromoDto,
  ): Promise<PromoResponse> {
    return this.promos.updatePlatform(u.id, id, dto);
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: PromoResponse })
  publish(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
  ): Promise<PromoResponse> {
    return this.promos.publishPlatform(u.id, id);
  }

  @Patch(':id/active')
  @ApiOkResponse({ type: PromoResponse })
  setActive(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: SetPromoActiveDto,
  ): Promise<PromoResponse> {
    return this.promos.setPlatformActive(u.id, id, dto.active);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  remove(@CurrentUser() u: AuthUser, @Param('id', ParseCuidPipe) id: string): Promise<void> {
    return this.promos.deletePlatform(u.id, id);
  }
}
