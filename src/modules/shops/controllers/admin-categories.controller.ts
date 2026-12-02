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
import { CategoriesAdminService } from '../categories-admin.service';
import {
  AdminMenuCategoryResponse,
  AdminShopCategoryResponse,
  CategoryOrderDto,
  CreateMenuCategoryDto,
  CreateShopCategoryDto,
  UpdateMenuCategoryDto,
  UpdateShopCategoryDto,
} from '../dto/category.dto';

const ORDER_DESC =
  '`ids` wajib memuat SEMUA id kategori tepat sekali; selain itu 400 VALIDATION_ERROR. ' +
  'sortOrder menjadi 1..n sesuai urutan. Mengembalikan daftar lengkap terurut (audit log).';

@ApiTags('admin / kategori')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin/menu-categories')
export class AdminMenuCategoriesController {
  constructor(private readonly categories: CategoriesAdminService) {}

  @Get()
  @ApiOperation({
    summary: 'Kategori menu global + jumlah menu & warung pemakai',
    description:
      'Urut sortOrder lalu nama. itemCount/shopCount hanya menghitung menu yang belum dihapus.',
  })
  @ApiOkResponse({ type: [AdminMenuCategoryResponse] })
  list(): Promise<AdminMenuCategoryResponse[]> {
    return this.categories.listMenu();
  }

  @Post()
  @ApiOperation({
    summary: 'Tambah kategori menu (ditaruh paling akhir)',
    description:
      '409 CATEGORY_NAME_TAKEN bila nama sudah ada (tanpa membedakan huruf besar/kecil).',
  })
  @ApiCreatedResponse({ type: AdminMenuCategoryResponse })
  create(
    @CurrentUser() u: AuthUser,
    @Body() dto: CreateMenuCategoryDto,
  ): Promise<AdminMenuCategoryResponse> {
    return this.categories.createMenu(u.id, dto);
  }

  @Put('order')
  @ApiOperation({ summary: 'Atur ulang urutan kategori menu', description: ORDER_DESC })
  @ApiOkResponse({ type: [AdminMenuCategoryResponse] })
  reorder(
    @CurrentUser() u: AuthUser,
    @Body() dto: CategoryOrderDto,
  ): Promise<AdminMenuCategoryResponse[]> {
    return this.categories.reorderMenu(u.id, dto.ids);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Ubah nama / aktifkan / nonaktifkan kategori menu',
    description:
      'Nonaktif = tidak bisa dipilih untuk menu baru; menu lama tetap tampil di kategorinya. ' +
      '404 bila tidak ada; 409 CATEGORY_NAME_TAKEN.',
  })
  @ApiOkResponse({ type: AdminMenuCategoryResponse })
  update(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: UpdateMenuCategoryDto,
  ): Promise<AdminMenuCategoryResponse> {
    return this.categories.updateMenu(u.id, id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Hapus kategori menu',
    description:
      '409 CATEGORY_IN_USE (details: { itemCount }) bila dirujuk menu mana pun, termasuk menu yang ' +
      'sudah dihapus — nonaktifkan saja.',
  })
  @ApiNoContentResponse()
  remove(@CurrentUser() u: AuthUser, @Param('id', ParseCuidPipe) id: string): Promise<void> {
    return this.categories.deleteMenu(u.id, id);
  }
}

@ApiTags('admin / kategori')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin/shop-categories')
export class AdminShopCategoriesController {
  constructor(private readonly categories: CategoriesAdminService) {}

  @Get()
  @ApiOperation({ summary: 'Kategori warung + jumlah warung pemakai (urut sortOrder lalu nama)' })
  @ApiOkResponse({ type: [AdminShopCategoryResponse] })
  list(): Promise<AdminShopCategoryResponse[]> {
    return this.categories.listShop();
  }

  @Post()
  @ApiOperation({
    summary: 'Tambah kategori warung (ditaruh paling akhir)',
    description:
      'slug opsional (kebab-case, maks. 40); bila kosong dibuat dari nama: huruf kecil, "&" → "dan", ' +
      'selain huruf/angka → "-". 409 CATEGORY_NAME_TAKEN / CATEGORY_SLUG_TAKEN.',
  })
  @ApiCreatedResponse({ type: AdminShopCategoryResponse })
  create(
    @CurrentUser() u: AuthUser,
    @Body() dto: CreateShopCategoryDto,
  ): Promise<AdminShopCategoryResponse> {
    return this.categories.createShop(u.id, dto);
  }

  @Put('order')
  @ApiOperation({ summary: 'Atur ulang urutan kategori warung', description: ORDER_DESC })
  @ApiOkResponse({ type: [AdminShopCategoryResponse] })
  reorder(
    @CurrentUser() u: AuthUser,
    @Body() dto: CategoryOrderDto,
  ): Promise<AdminShopCategoryResponse[]> {
    return this.categories.reorderShop(u.id, dto.ids);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Ubah nama / slug / gambar / aktifkan / nonaktifkan kategori warung',
    description:
      'Nonaktif = tidak tampil di GET /shop-categories & tidak bisa dipilih warung (warung yang ' +
      'sudah memakainya tetap boleh mempertahankannya). slug diganti manual (tidak mengikuti nama); ' +
      'warung tetap terpasang, tetapi filter ?category= dengan slug lama tidak cocok lagi. ' +
      '404 bila tidak ada; 409 CATEGORY_NAME_TAKEN / CATEGORY_SLUG_TAKEN.',
  })
  @ApiOkResponse({ type: AdminShopCategoryResponse })
  update(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: UpdateShopCategoryDto,
  ): Promise<AdminShopCategoryResponse> {
    return this.categories.updateShop(u.id, id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Hapus kategori warung',
    description:
      '409 CATEGORY_IN_USE (details: { shopCount }) bila masih dipakai warung — nonaktifkan saja.',
  })
  @ApiNoContentResponse()
  remove(@CurrentUser() u: AuthUser, @Param('id', ParseCuidPipe) id: string): Promise<void> {
    return this.categories.deleteShop(u.id, id);
  }
}
