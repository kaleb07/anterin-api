import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { UploadedAsset } from '@/infrastructure/prisma/generated/client';
import type { CloudinaryResource } from '@/infrastructure/cloudinary/cloudinary.client';
import { UploadsService } from '@/modules/uploads/uploads.service';
import {
  CATEGORY_IMAGE_WIDTH,
  assertSelectableCategory,
  compareCategories,
} from './category-rules';
import type { CreateMenuItemDto, UpdateMenuItemDto } from './dto/menu.dto';
import type {
  MenuCategoryOptionResponse,
  MenuCategoryResponse,
  MenuItemResponse,
} from './dto/shop.response';
import { ShopsService } from './shops.service';

/** Menu warung milik merchant yang login. Semua query di-scope `shopId` milik merchant (anti-IDOR). */
@Injectable()
export class MenusService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly shops: ShopsService,
    private readonly uploads: UploadsService,
  ) {}

  /**
   * M04 – menu warung per kategori GLOBAL, termasuk yang habis. Hanya kategori yang berisi ≥1 menu
   * (belum dihapus) warung ini, urut sortOrder global.
   */
  async list(ownerId: string): Promise<MenuCategoryResponse[]> {
    return (await this.shops.getMerchantShop(ownerId)).menu;
  }

  /** Pilihan kategori saat menambah/mengubah menu: kategori global AKTIF, urut sortOrder → nama. */
  async categoryOptions(): Promise<MenuCategoryOptionResponse[]> {
    const rows = await this.prisma.menuCategory.findMany({
      where: { isActive: true },
      select: { id: true, name: true, sortOrder: true, image: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return rows.sort(compareCategories).map((c) => ({
      id: c.id,
      name: c.name,
      imageUrl: this.uploads.publicUrl(c.image, CATEGORY_IMAGE_WIDTH),
    }));
  }

  async createItem(ownerId: string, dto: CreateMenuItemDto): Promise<MenuItemResponse> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    await this.selectableCategory(dto.categoryId);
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
    // Kategori baru wajib aktif; kategori yang sudah terpasang boleh dipertahankan walau nonaktif.
    if (dto.categoryId && dto.categoryId !== existing.categoryId) {
      await this.selectableCategory(dto.categoryId, existing.categoryId);
    }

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

  /** 400 MENU_CATEGORY_INVALID bila kategori global tidak ada / nonaktif. */
  private async selectableCategory(id: string, currentCategoryId?: string): Promise<void> {
    const category = await this.prisma.menuCategory.findUnique({
      where: { id },
      select: { id: true, isActive: true },
    });
    assertSelectableCategory(category, currentCategoryId);
  }

  private async ownedItem(shopId: string, id: string) {
    const item = await this.prisma.menuItem.findFirst({ where: { id, shopId, deletedAt: null } });
    if (!item) throw new NotFoundException();
    return item;
  }
}
