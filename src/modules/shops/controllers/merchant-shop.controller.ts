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
  UseGuards,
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
import { AttachAssetDto } from '@/modules/uploads/uploads.dto';
import { PartnerActiveGuard } from '@/modules/partners/access/partner-active.guard';
import {
  CreateMenuCategoryDto,
  CreateMenuItemDto,
  SetAvailabilityDto,
  UpdateMenuCategoryDto,
  UpdateMenuItemDto,
} from '../dto/menu.dto';
import { ShopHoursListDto, UpdateShopProfileDto, UpdateShopStatusDto } from '../dto/shop.dto';
import { MenuCategoryResponse, MenuItemResponse, MerchantShopResponse } from '../dto/shop.response';
import { MenusService } from '../menus.service';
import { ShopsService } from '../shops.service';

@ApiTags('merchant / warung & menu')
@ApiBearerAuth('access-token')
@Roles('MERCHANT')
@Controller('merchant')
export class MerchantShopController {
  constructor(
    private readonly shops: ShopsService,
    private readonly menus: MenusService,
  ) {}

  @Get('shop')
  @ApiOperation({ summary: 'Profil warung (M10)' })
  @ApiOkResponse({ type: MerchantShopResponse })
  get(@CurrentUser() u: AuthUser): Promise<MerchantShopResponse> {
    return this.shops.getMerchantShop(u.id);
  }

  @Patch('shop')
  @ApiOperation({ summary: 'Ubah nama/kategori/telepon/deskripsi warung' })
  @ApiOkResponse({ type: MerchantShopResponse })
  update(
    @CurrentUser() u: AuthUser,
    @Body() dto: UpdateShopProfileDto,
  ): Promise<MerchantShopResponse> {
    return this.shops.updateProfile(u.id, dto);
  }

  @Put('shop/hours')
  @ApiOperation({ summary: 'Atur jam operasional (WIB)' })
  @ApiOkResponse({ type: MerchantShopResponse })
  setHours(
    @CurrentUser() u: AuthUser,
    @Body() dto: ShopHoursListDto,
  ): Promise<MerchantShopResponse> {
    return this.shops.setHours(u.id, dto.hours);
  }

  @Patch('shop/status')
  @UseGuards(PartnerActiveGuard)
  @ApiOperation({
    summary: 'Tombol Buka / Tutup / Istirahat',
    description: '403 PARTNER_NOT_APPROVED sebelum pendaftaran disetujui admin.',
  })
  @ApiOkResponse({ type: MerchantShopResponse })
  setStatus(
    @CurrentUser() u: AuthUser,
    @Body() dto: UpdateShopStatusDto,
  ): Promise<MerchantShopResponse> {
    return this.shops.setStatus(u.id, dto.opStatus);
  }

  @Put('shop/banner')
  @ApiOperation({ summary: 'Ganti banner (publicId hasil unggah purpose SHOP_BANNER)' })
  @ApiOkResponse({ type: MerchantShopResponse })
  setBanner(
    @CurrentUser() u: AuthUser,
    @Body() dto: AttachAssetDto,
  ): Promise<MerchantShopResponse> {
    return this.shops.setBanner(u.id, dto.publicId);
  }

  @Get('menu')
  @ApiOperation({ summary: 'Semua kategori & menu termasuk yang habis (M04)' })
  @ApiOkResponse({ type: [MenuCategoryResponse] })
  menu(@CurrentUser() u: AuthUser): Promise<MenuCategoryResponse[]> {
    return this.menus.list(u.id);
  }

  @Post('menu-categories')
  @ApiOperation({ summary: 'Tambah kategori menu' })
  createCategory(@CurrentUser() u: AuthUser, @Body() dto: CreateMenuCategoryDto) {
    return this.menus.createCategory(u.id, dto);
  }

  @Patch('menu-categories/:id')
  @ApiOperation({ summary: 'Ubah kategori menu' })
  updateCategory(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: UpdateMenuCategoryDto,
  ) {
    return this.menus.updateCategory(u.id, id, dto);
  }

  @Delete('menu-categories/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Hapus kategori (409 bila masih berisi menu)' })
  @ApiNoContentResponse()
  deleteCategory(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
  ): Promise<void> {
    return this.menus.deleteCategory(u.id, id);
  }

  @Post('menu-items')
  @ApiOperation({ summary: 'Tambah menu (M05)' })
  @ApiCreatedResponse({ type: MenuItemResponse })
  createItem(
    @CurrentUser() u: AuthUser,
    @Body() dto: CreateMenuItemDto,
  ): Promise<MenuItemResponse> {
    return this.menus.createItem(u.id, dto);
  }

  @Patch('menu-items/:id')
  @ApiOperation({ summary: 'Ubah menu (M05)' })
  @ApiOkResponse({ type: MenuItemResponse })
  updateItem(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: UpdateMenuItemDto,
  ): Promise<MenuItemResponse> {
    return this.menus.updateItem(u.id, id, dto);
  }

  @Patch('menu-items/:id/availability')
  @ApiOperation({ summary: 'Toggle Tersedia/Habis' })
  @ApiOkResponse({ type: MenuItemResponse })
  setAvailability(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: SetAvailabilityDto,
  ): Promise<MenuItemResponse> {
    return this.menus.setAvailability(u.id, id, dto.isAvailable);
  }

  @Delete('menu-items/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Hapus menu' })
  @ApiNoContentResponse()
  deleteItem(@CurrentUser() u: AuthUser, @Param('id', ParseCuidPipe) id: string): Promise<void> {
    return this.menus.deleteItem(u.id, id);
  }
}
