import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { type AuthedRequest, CurrentUser, Public, Roles } from '@/common/decorators';
import { ParseCuidPipe } from '@/common/pipes/parse-cuid.pipe';
import type { AuthUser } from '@/common/types/auth-user';
import { BestSellersQueryDto, ListShopsQueryDto, ShopDetailQueryDto } from '../dto/shop.dto';
import {
  BestSellersResponse,
  MenuCategoryOptionResponse,
  ShopCategoryOptionResponse,
  ShopDetailResponse,
  ShopListResponse,
} from '../dto/shop.response';
import { BestSellersService } from '../best-sellers.service';
import { FavoritesService } from '../favorites.service';
import { MenusService } from '../menus.service';
import { ShopsService } from '../shops.service';

class FavoriteResponse {
  @ApiProperty() shopId!: string;
  @ApiProperty() createdAt!: Date;
}

@ApiTags('katalog')
@Controller()
export class CatalogController {
  constructor(
    private readonly shops: ShopsService,
    private readonly bestSellers: BestSellersService,
    private readonly menus: MenusService,
  ) {}

  @Public()
  @Get('shop-categories')
  @ApiOperation({ summary: 'Kategori warung aktif (filter layar 02, pilihan profil warung)' })
  @ApiOkResponse({ type: [ShopCategoryOptionResponse] })
  categories(): Promise<ShopCategoryOptionResponse[]> {
    return this.shops.categoryOptions();
  }

  @Public()
  @Get('menu-categories')
  @ApiOperation({
    summary: 'Kategori menu global aktif (filter layar 02 "Kategori menu")',
    description: 'Sama dengan pilihan merchant; urut sortOrder lalu nama, dengan imageUrl.',
  })
  @ApiOkResponse({ type: [MenuCategoryOptionResponse] })
  menuCategories(): Promise<MenuCategoryOptionResponse[]> {
    return this.menus.categoryOptions();
  }

  @Public()
  @Get('catalog/best-sellers')
  @ApiOperation({
    summary: 'Pilihan terlaris di sekitar (01): menu & warung, "X terjual" 30 hari',
    description:
      'Publik. Warung aktif dalam radius (PostGIS ST_DWithin). "X terjual" dihitung dari pesanan ' +
      'DELIVERED dalam `windowDays` hari: menu = Σ qty (baris yang dihapus tidak dihitung), ' +
      'warung = jumlah pesanan. Urut terjual → rating warung → jarak. Bila kurang dari `limit`, ' +
      'diisi cadangan (soldCount 0; menu rekomendasi dulu) agar bagian ini tidak kosong.',
  })
  @ApiOkResponse({ type: BestSellersResponse })
  bestSellersNearby(@Query() query: BestSellersQueryDto): Promise<BestSellersResponse> {
    return this.bestSellers.get(query);
  }

  @Public()
  @Get('shops')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Warung terdekat (02) — PostGIS ST_DWithin, buka lebih dulu lalu jarak',
    description:
      'Publik. Bila mengirim Bearer token, `isFavorite` terisi dan `favorites=true` bisa dipakai.',
  })
  @ApiOkResponse({ type: ShopListResponse })
  list(@Query() query: ListShopsQueryDto, @Req() req: AuthedRequest): Promise<ShopListResponse> {
    return this.shops.list(query, req.user?.id);
  }

  @Public()
  @Get('shops/:id')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Detail warung + menu (03, 03b — menu tetap terlihat saat tutup)' })
  @ApiOkResponse({ type: ShopDetailResponse })
  detail(
    @Param('id', ParseCuidPipe) id: string,
    @Query() query: ShopDetailQueryDto,
    @Req() req: AuthedRequest,
  ): Promise<ShopDetailResponse> {
    return this.shops.detail(id, query, req.user?.id);
  }
}

@ApiTags('me / favorit')
@ApiBearerAuth('access-token')
@Roles('CUSTOMER')
@Controller('me/favorites/shops')
export class FavoritesController {
  constructor(private readonly favorites: FavoritesService) {}

  @Get()
  @ApiOperation({ summary: 'Warung favorit' })
  @ApiOkResponse({ type: [FavoriteResponse] })
  list(@CurrentUser() u: AuthUser): Promise<FavoriteResponse[]> {
    return this.favorites.list(u.id);
  }

  @Put(':shopId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Tandai favorit (idempoten)' })
  @ApiNoContentResponse()
  add(@CurrentUser() u: AuthUser, @Param('shopId', ParseCuidPipe) shopId: string): Promise<void> {
    return this.favorites.add(u.id, shopId);
  }

  @Delete(':shopId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Hapus dari favorit (idempoten)' })
  @ApiNoContentResponse()
  remove(
    @CurrentUser() u: AuthUser,
    @Param('shopId', ParseCuidPipe) shopId: string,
  ): Promise<void> {
    return this.favorites.remove(u.id, shopId);
  }
}
