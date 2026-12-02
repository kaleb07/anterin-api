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
import { CreateMenuItemDto, SetAvailabilityDto, UpdateMenuItemDto } from '../dto/menu.dto';
import {
  CreateShopHolidayDto,
  PauseShopDto,
  ShopHoursListDto,
  UpdateShopProfileDto,
  UpdateShopSettingsDto,
  UpdateShopStatusDto,
} from '../dto/shop.dto';
import {
  MenuCategoryOptionResponse,
  MenuCategoryResponse,
  MenuItemResponse,
  MerchantShopResponse,
  ShopHolidayResponse,
  ShopSettingsResponse,
} from '../dto/shop.response';
import { MenusService } from '../menus.service';
import { ShopOperationsService } from '../shop-operations.service';
import { ShopsService } from '../shops.service';

@ApiTags('merchant / warung & menu')
@ApiBearerAuth('access-token')
@Roles('MERCHANT')
@Controller('merchant')
export class MerchantShopController {
  constructor(
    private readonly shops: ShopsService,
    private readonly menus: MenusService,
    private readonly ops: ShopOperationsService,
  ) {}

  @Get('shop')
  @ApiOperation({ summary: 'Profil warung (M10)' })
  @ApiOkResponse({ type: MerchantShopResponse })
  get(@CurrentUser() u: AuthUser): Promise<MerchantShopResponse> {
    return this.shops.getMerchantShop(u.id);
  }

  @Patch('shop')
  @ApiOperation({
    summary: 'Ubah nama/kategori/telepon/deskripsi warung',
    description:
      'categorySlugs: tiap slug harus kategori warung AKTIF, atau sudah terpasang di warung ini ' +
      '(kategori yang dinonaktifkan admin boleh dipertahankan). Selain itu 400 VALIDATION_ERROR ' +
      '(field categorySlugs).',
  })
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
    description:
      'Selalu menghapus settings.breakUntil (BREAK lewat tombol ini = istirahat manual tanpa buka ' +
      'otomatis). 403 PARTNER_NOT_APPROVED sebelum pendaftaran disetujui admin.',
  })
  @ApiOkResponse({ type: MerchantShopResponse })
  setStatus(
    @CurrentUser() u: AuthUser,
    @Body() dto: UpdateShopStatusDto,
  ): Promise<MerchantShopResponse> {
    return this.shops.setStatus(u.id, dto.opStatus);
  }

  @Post('shop/pause')
  @HttpCode(HttpStatus.OK)
  @UseGuards(PartnerActiveGuard)
  @ApiOperation({
    summary: '"Tutup sementara" 30/60/120 menit atau sampai akhir hari — buka lagi otomatis',
    description:
      'Isi tepat satu: `minutes` (30|60|120) atau `untilEndOfDay: true` (akhir shift yang sedang ' +
      'berjalan, atau tengah malam WIB bila di luar jam). opStatus → BREAK + settings.breakUntil. ' +
      '400 VALIDATION_ERROR bila keduanya/tidak ada; 403 PARTNER_NOT_APPROVED sebelum disetujui admin.',
  })
  @ApiOkResponse({ type: MerchantShopResponse })
  pause(@CurrentUser() u: AuthUser, @Body() dto: PauseShopDto): Promise<MerchantShopResponse> {
    return this.ops.pause(u.id, dto);
  }

  @Get('shop/settings')
  @ApiOperation({ summary: 'Pengaturan operasional: terima otomatis, siap dalam, maks. pesanan' })
  @ApiOkResponse({ type: ShopSettingsResponse })
  settings(@CurrentUser() u: AuthUser): Promise<ShopSettingsResponse> {
    return this.ops.getSettings(u.id);
  }

  @Patch('shop/settings')
  @ApiOperation({
    summary: 'Ubah pengaturan operasional (sebagian)',
    description: 'maxActiveOrders: 1–50, atau null = tanpa batas. defaultPrepMinutes: 10|15|20|30.',
  })
  @ApiOkResponse({ type: ShopSettingsResponse })
  updateSettings(
    @CurrentUser() u: AuthUser,
    @Body() dto: UpdateShopSettingsDto,
  ): Promise<ShopSettingsResponse> {
    return this.ops.updateSettings(u.id, dto);
  }

  @Get('shop/holidays')
  @ApiOperation({ summary: 'Hari libur mendatang (mulai hari ini WIB), urut tanggal' })
  @ApiOkResponse({ type: [ShopHolidayResponse] })
  holidays(@CurrentUser() u: AuthUser): Promise<ShopHolidayResponse[]> {
    return this.ops.listHolidays(u.id);
  }

  @Post('shop/holidays')
  @ApiOperation({
    summary: 'Tambah hari libur / tutup lebih awal',
    description:
      '409 CONFLICT bila tanggal sudah ada; 400 bila tanggal di luar hari ini s.d. +366 hari.',
  })
  @ApiCreatedResponse({ type: ShopHolidayResponse })
  addHoliday(
    @CurrentUser() u: AuthUser,
    @Body() dto: CreateShopHolidayDto,
  ): Promise<ShopHolidayResponse> {
    return this.ops.createHoliday(u.id, dto);
  }

  @Delete('shop/holidays/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Hapus hari libur' })
  @ApiNoContentResponse()
  deleteHoliday(@CurrentUser() u: AuthUser, @Param('id', ParseCuidPipe) id: string): Promise<void> {
    return this.ops.deleteHoliday(u.id, id);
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
  @ApiOperation({
    summary: 'Menu per kategori, termasuk yang habis (M04)',
    description:
      'Dikelompokkan per kategori menu GLOBAL; hanya kategori yang berisi ≥1 menu (belum dihapus) ' +
      'warung ini, urut sortOrder global. Kategori nonaktif tetap tampil bila masih berisi menu.',
  })
  @ApiOkResponse({ type: [MenuCategoryResponse] })
  menu(@CurrentUser() u: AuthUser): Promise<MenuCategoryResponse[]> {
    return this.menus.list(u.id);
  }

  @Get('menu-categories')
  @ApiOperation({
    summary: 'Pilihan kategori menu (global, aktif) untuk form tambah/ubah menu',
    description: 'Dikelola admin; urut sortOrder lalu nama. Merchant tidak bisa menambah kategori.',
  })
  @ApiOkResponse({ type: [MenuCategoryOptionResponse] })
  menuCategories(): Promise<MenuCategoryOptionResponse[]> {
    return this.menus.categoryOptions();
  }

  @Post('menu-items')
  @ApiOperation({
    summary: 'Tambah menu (M05)',
    description: '400 MENU_CATEGORY_INVALID bila categoryId tidak ada / kategori nonaktif.',
  })
  @ApiCreatedResponse({ type: MenuItemResponse })
  createItem(
    @CurrentUser() u: AuthUser,
    @Body() dto: CreateMenuItemDto,
  ): Promise<MenuItemResponse> {
    return this.menus.createItem(u.id, dto);
  }

  @Patch('menu-items/:id')
  @ApiOperation({
    summary: 'Ubah menu (M05)',
    description:
      'Bila categoryId diganti, kategori baru harus aktif (400 MENU_CATEGORY_INVALID); ' +
      'mempertahankan kategori yang kini nonaktif tetap boleh.',
  })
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
