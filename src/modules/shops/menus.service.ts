import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { UploadedAsset } from '@/infrastructure/prisma/generated/client';
import type { CloudinaryResource } from '@/infrastructure/cloudinary/cloudinary.client';
import { UploadsService } from '@/modules/uploads/uploads.service';
import type {
  CreateMenuCategoryDto,
  CreateMenuItemDto,
  UpdateMenuCategoryDto,
  UpdateMenuItemDto,
} from './dto/menu.dto';
import type { MenuCategoryResponse, MenuItemResponse } from './dto/shop.response';
import { ShopsService } from './shops.service';

/** Menu warung milik merchant yang login. Semua query di-scope `shopId` milik merchant (anti-IDOR). */
@Injectable()
export class MenusService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly shops: ShopsService,
    private readonly uploads: UploadsService,
  ) {}

  /** M04 – semua kategori & menu, termasuk yang habis. */
  async list(ownerId: string): Promise<MenuCategoryResponse[]> {
    return (await this.shops.getMerchantShop(ownerId)).menu;
  }

  async createCategory(ownerId: string, dto: CreateMenuCategoryDto) {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    return this.prisma.menuCategory.create({
      data: { shopId, name: dto.name, sortOrder: dto.sortOrder ?? 0 },
      select: { id: true, name: true, sortOrder: true },
    });
  }

  async updateCategory(ownerId: string, id: string, dto: UpdateMenuCategoryDto) {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    await this.ownedCategory(shopId, id);
    return this.prisma.menuCategory.update({
      where: { id },
      data: { name: dto.name, sortOrder: dto.sortOrder },
      select: { id: true, name: true, sortOrder: true },
    });
  }

  async deleteCategory(ownerId: string, id: string): Promise<void> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    await this.ownedCategory(shopId, id);
    const inUse = await this.prisma.menuItem.count({ where: { categoryId: id, deletedAt: null } });
    if (inUse > 0) {
      throw new AppException(
        ErrorCode.MENU_CATEGORY_IN_USE,
        'Pindahkan atau hapus menu di kategori ini terlebih dahulu.',
        HttpStatus.CONFLICT,
      );
    }
    // Item terhapus (soft) yang masih merujuk kategori ini ikut dipindah agar FK tetap valid.
    const fallback = await this.prisma.menuItem.count({ where: { categoryId: id } });
    if (fallback > 0) {
      throw new AppException(
        ErrorCode.MENU_CATEGORY_IN_USE,
        'Kategori masih dirujuk riwayat menu; ubah namanya saja.',
        HttpStatus.CONFLICT,
      );
    }
    await this.prisma.menuCategory.delete({ where: { id } });
  }

  async createItem(ownerId: string, dto: CreateMenuItemDto): Promise<MenuItemResponse> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    await this.ownedCategory(shopId, dto.categoryId);
    const photo = dto.photoPublicId
      ? await this.uploads.verify(ownerId, 'MENU_PHOTO', dto.photoPublicId)
      : null;
    const item = await this.prisma.$transaction(async (tx) => {
      const attached = photo
        ? await this.uploads.markAttached(photo.asset, photo.resource, tx)
        : null;
      return tx.menuItem.create({
        data: {
          shopId,
          categoryId: dto.categoryId,
          name: dto.name,
          description: dto.description ?? null,
          price: dto.price,
          isAvailable: dto.isAvailable ?? true,
          isRecommended: dto.isRecommended ?? false,
          sortOrder: dto.sortOrder ?? 0,
          photoAssetId: attached?.id ?? null,
        },
        include: { photo: true },
      });
    });
    return this.shops.menuItemResponse(item);
  }

  async updateItem(ownerId: string, id: string, dto: UpdateMenuItemDto): Promise<MenuItemResponse> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    const existing = await this.ownedItem(shopId, id);
    if (dto.categoryId) await this.ownedCategory(shopId, dto.categoryId);

    let photo: { asset: UploadedAsset; resource: CloudinaryResource } | null = null;
    if (dto.photoPublicId)
      photo = await this.uploads.verify(ownerId, 'MENU_PHOTO', dto.photoPublicId);
    const replacePhoto = dto.photoPublicId !== undefined;

    const item = await this.prisma.$transaction(async (tx) => {
      const attached = photo
        ? await this.uploads.markAttached(photo.asset, photo.resource, tx)
        : null;
      const updated = await tx.menuItem.update({
        where: { id },
        data: {
          categoryId: dto.categoryId,
          name: dto.name,
          description: dto.description,
          price: dto.price,
          isAvailable: dto.isAvailable,
          isRecommended: dto.isRecommended,
          sortOrder: dto.sortOrder,
          ...(replacePhoto && { photoAssetId: attached?.id ?? null }),
        },
        include: { photo: true },
      });
      if (replacePhoto && existing.photoAssetId)
        await this.uploads.release(existing.photoAssetId, tx);
      return updated;
    });
    return this.shops.menuItemResponse(item);
  }

  async setAvailability(
    ownerId: string,
    id: string,
    isAvailable: boolean,
  ): Promise<MenuItemResponse> {
    return this.updateItem(ownerId, id, { isAvailable });
  }

  /** Soft delete: riwayat pesanan tetap bisa merujuk item lama. */
  async deleteItem(ownerId: string, id: string): Promise<void> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    await this.ownedItem(shopId, id);
    await this.prisma.menuItem.update({
      where: { id },
      data: { deletedAt: new Date(), isAvailable: false, isRecommended: false },
    });
  }

  private async ownedCategory(shopId: string, id: string): Promise<void> {
    const found = await this.prisma.menuCategory.count({ where: { id, shopId } });
    if (!found) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [{ field: 'categoryId', messages: ['Kategori menu tidak ditemukan.'] }],
      );
    }
  }

  private async ownedItem(shopId: string, id: string) {
    const item = await this.prisma.menuItem.findFirst({ where: { id, shopId, deletedAt: null } });
    if (!item) throw new NotFoundException();
    return item;
  }
}
