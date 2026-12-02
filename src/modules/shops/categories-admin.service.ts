import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { isPrismaKnownError } from '@/common/filters/prisma-error.mapper';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { Prisma } from '@/infrastructure/prisma/generated/client';
import { AuditService } from '@/modules/audit/audit.service';
import { UploadsService } from '@/modules/uploads/uploads.service';
import { CATEGORY_IMAGE_WIDTH, assertCompleteOrder, slugify } from './category-rules';
import type {
  AdminMenuCategoryResponse,
  AdminShopCategoryResponse,
  CreateMenuCategoryDto,
  CreateShopCategoryDto,
  UpdateMenuCategoryDto,
  UpdateShopCategoryDto,
} from './dto/category.dto';

type Tx = Prisma.TransactionClient;

const MENU = 'menu_category';
const SHOP = 'shop_category';

/** Kolom kategori menu untuk audit log (sebelum/sesudah) — termasuk aset gambar. */
const MENU_AUDIT_FIELDS = {
  id: true,
  name: true,
  sortOrder: true,
  isActive: true,
  imageAssetId: true,
} satisfies Prisma.MenuCategorySelect;

/** Kolom kategori warung untuk audit log (sebelum/sesudah) — termasuk aset gambar. */
const SHOP_AUDIT_FIELDS = {
  id: true,
  slug: true,
  name: true,
  sortOrder: true,
  isActive: true,
  imageAssetId: true,
} satisfies Prisma.ShopCategorySelect;

const nameTaken = () =>
  new AppException(
    ErrorCode.CATEGORY_NAME_TAKEN,
    'Nama kategori sudah dipakai.',
    HttpStatus.CONFLICT,
  );

const slugTaken = () =>
  new AppException(
    ErrorCode.CATEGORY_SLUG_TAKEN,
    'Slug kategori sudah dipakai.',
    HttpStatus.CONFLICT,
  );

const isUniqueViolation = (e: unknown) => isPrismaKnownError(e) && e.code === 'P2002';
const isFkViolation = (e: unknown) => isPrismaKnownError(e) && e.code === 'P2003';

/**
 * Admin kategori GLOBAL: kategori menu (dipilih merchant saat menambah menu) & kategori warung
 * (filter pelanggan, profil warung). Nama unik tanpa membedakan huruf besar/kecil (unique index
 * lower(name) di DB sebagai pengaman balapan). Hapus hanya bila tidak dipakai; selain itu nonaktifkan.
 * Setiap perubahan tercatat di audit log dalam transaksi yang sama.
 */
@Injectable()
export class CategoriesAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly uploads: UploadsService,
  ) {}

  // ───────────── Kategori menu ─────────────

  async listMenu(): Promise<AdminMenuCategoryResponse[]> {
    const [rows, usage] = await Promise.all([
      this.prisma.menuCategory.findMany({
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, sortOrder: true, isActive: true, image: true },
      }),
      this.prisma.$queryRaw<{ category_id: string; items: bigint; shops: bigint }[]>`
        SELECT category_id, count(*) AS items, count(DISTINCT shop_id) AS shops
        FROM menu_items WHERE deleted_at IS NULL GROUP BY category_id`,
    ]);
    const byId = new Map(usage.map((u) => [u.category_id, u]));
    return rows.map(({ image, ...r }) => ({
      ...r,
      imageUrl: this.uploads.publicUrl(image, CATEGORY_IMAGE_WIDTH),
      itemCount: Number(byId.get(r.id)?.items ?? 0),
      shopCount: Number(byId.get(r.id)?.shops ?? 0),
    }));
  }

  async createMenu(
    adminId: string,
    dto: CreateMenuCategoryDto,
  ): Promise<AdminMenuCategoryResponse> {
    await this.assertMenuNameFree(dto.name);
    // Verifikasi unggahan SEBELUM transaksi (cek Cloudinary), ditandai terpakai di dalamnya.
    const image = dto.imagePublicId
      ? await this.uploads.verify(adminId, 'CATEGORY_IMAGE', dto.imagePublicId)
      : null;
    const created = await this.uniqueGuard(() =>
      this.prisma.$transaction(async (tx) => {
        const attached = image
          ? await this.uploads.markAttached(image.asset, image.resource, tx)
          : null;
        const last = await tx.menuCategory.aggregate({ _max: { sortOrder: true } });
        const row = await tx.menuCategory.create({
          data: {
            name: dto.name,
            isActive: dto.isActive ?? true,
            sortOrder: (last._max.sortOrder ?? 0) + 1,
            imageAssetId: attached?.id ?? null,
          },
          select: MENU_AUDIT_FIELDS,
        });
        await this.audit.record(
          {
            actorId: adminId,
            action: `${MENU}.create`,
            entityType: MENU,
            entityId: row.id,
            after: row,
          },
          tx,
        );
        return { row, attached };
      }),
    );
    const { id, name, sortOrder, isActive } = created.row;
    return {
      id,
      name,
      sortOrder,
      isActive,
      imageUrl: this.uploads.publicUrl(created.attached, CATEGORY_IMAGE_WIDTH),
      itemCount: 0,
      shopCount: 0,
    };
  }

  /**
   * Ubah nama / status / gambar. `imagePublicId`: string = ganti, null = hapus, tidak dikirim = tetap.
   * Gambar lama dihapus dari DB & antre dihapus di Cloudinary dalam transaksi yang sama.
   */
  async updateMenu(
    adminId: string,
    id: string,
    dto: UpdateMenuCategoryDto,
  ): Promise<AdminMenuCategoryResponse> {
    const before = await this.prisma.menuCategory.findUnique({
      where: { id },
      select: MENU_AUDIT_FIELDS,
    });
    if (!before) throw new NotFoundException();
    if (dto.name !== undefined) await this.assertMenuNameFree(dto.name, id);
    const replaceImage = dto.imagePublicId !== undefined;
    const image = dto.imagePublicId
      ? await this.uploads.verify(adminId, 'CATEGORY_IMAGE', dto.imagePublicId)
      : null;
    await this.uniqueGuard(() =>
      this.prisma.$transaction(async (tx) => {
        const attached = image
          ? await this.uploads.markAttached(image.asset, image.resource, tx)
          : null;
        const after = await tx.menuCategory.update({
          where: { id },
          data: {
            name: dto.name,
            isActive: dto.isActive,
            ...(replaceImage && { imageAssetId: attached?.id ?? null }),
          },
          select: MENU_AUDIT_FIELDS,
        });
        if (replaceImage && before.imageAssetId) {
          await this.uploads.release(before.imageAssetId, tx);
        }
        await this.audit.record(
          {
            actorId: adminId,
            action: `${MENU}.update`,
            entityType: MENU,
            entityId: id,
            before,
            after,
          },
          tx,
        );
      }),
    );
    return this.menuRow(id);
  }

  async reorderMenu(adminId: string, ids: string[]): Promise<AdminMenuCategoryResponse[]> {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.menuCategory.findMany({
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true },
      });
      const before = rows.map((r) => r.id);
      assertCompleteOrder(ids, before);
      await this.applyOrder(tx, 'menu_categories', ids);
      await this.audit.record(
        {
          actorId: adminId,
          action: `${MENU}.reorder`,
          entityType: MENU,
          entityId: 'order',
          before,
          after: ids,
        },
        tx,
      );
    });
    return this.listMenu();
  }

  /**
   * 409 CATEGORY_IN_USE bila dirujuk menu mana pun — termasuk menu terhapus (FK riwayat pesanan).
   * Gambarnya ikut dihapus (DB + antre hapus di Cloudinary).
   */
  async deleteMenu(adminId: string, id: string): Promise<void> {
    const before = await this.prisma.menuCategory.findUnique({
      where: { id },
      select: MENU_AUDIT_FIELDS,
    });
    if (!before) throw new NotFoundException();
    const itemCount = await this.prisma.menuItem.count({ where: { categoryId: id } });
    if (itemCount > 0) throw menuCategoryInUse(itemCount);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.menuCategory.delete({ where: { id } });
        await this.uploads.release(before.imageAssetId, tx);
        await this.audit.record(
          { actorId: adminId, action: `${MENU}.delete`, entityType: MENU, entityId: id, before },
          tx,
        );
      });
    } catch (e) {
      // Balapan: menu baru dibuat di kategori ini setelah pengecekan.
      if (isFkViolation(e)) throw menuCategoryInUse(1);
      throw e;
    }
  }

  // ───────────── Kategori warung ─────────────

  async listShop(): Promise<AdminShopCategoryResponse[]> {
    const [rows, usage] = await Promise.all([
      this.prisma.shopCategory.findMany({
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, slug: true, name: true, sortOrder: true, isActive: true, image: true },
      }),
      this.prisma.shopCategoryOnShop.groupBy({ by: ['categoryId'], _count: { _all: true } }),
    ]);
    const counts = new Map(usage.map((u) => [u.categoryId, u._count._all]));
    return rows.map(({ image, ...r }) => ({
      ...r,
      imageUrl: this.uploads.publicUrl(image, CATEGORY_IMAGE_WIDTH),
      shopCount: counts.get(r.id) ?? 0,
    }));
  }

  async createShop(
    adminId: string,
    dto: CreateShopCategoryDto,
  ): Promise<AdminShopCategoryResponse> {
    const slug = dto.slug ?? slugify(dto.name);
    if (!slug) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [{ field: 'slug', messages: ['Slug tidak bisa dibuat dari nama ini; isi slug manual.'] }],
      );
    }
    await this.assertShopNameFree(dto.name);
    if (await this.prisma.shopCategory.count({ where: { slug } })) throw slugTaken();
    // Verifikasi unggahan SEBELUM transaksi (cek Cloudinary), ditandai terpakai di dalamnya.
    const image = dto.imagePublicId
      ? await this.uploads.verify(adminId, 'CATEGORY_IMAGE', dto.imagePublicId)
      : null;
    const created = await this.uniqueGuard(
      () =>
        this.prisma.$transaction(async (tx) => {
          const attached = image
            ? await this.uploads.markAttached(image.asset, image.resource, tx)
            : null;
          const last = await tx.shopCategory.aggregate({ _max: { sortOrder: true } });
          const row = await tx.shopCategory.create({
            data: {
              name: dto.name,
              slug,
              sortOrder: (last._max.sortOrder ?? 0) + 1,
              imageAssetId: attached?.id ?? null,
            },
            select: SHOP_AUDIT_FIELDS,
          });
          await this.audit.record(
            {
              actorId: adminId,
              action: `${SHOP}.create`,
              entityType: SHOP,
              entityId: row.id,
              after: row,
            },
            tx,
          );
          return { row, attached };
        }),
      // Balapan: bedakan slug vs nama dengan cek ulang.
      async () =>
        (await this.prisma.shopCategory.count({ where: { slug } })) ? slugTaken() : nameTaken(),
    );
    const { id, name, sortOrder, isActive } = created.row;
    return {
      id,
      slug: created.row.slug,
      name,
      sortOrder,
      isActive,
      imageUrl: this.uploads.publicUrl(created.attached, CATEGORY_IMAGE_WIDTH),
      shopCount: 0,
    };
  }

  /**
   * `slug` boleh diganti manual (tidak dibuat ulang dari nama). Relasi warung memakai id, jadi
   * warung tetap terpasang; hanya klien yang menyimpan slug lama (mis. filter `?category=`) perlu
   * memakai slug baru. `imagePublicId`: string = ganti, null = hapus, tidak dikirim = tetap; gambar
   * lama dilepas dalam transaksi yang sama.
   */
  async updateShop(
    adminId: string,
    id: string,
    dto: UpdateShopCategoryDto,
  ): Promise<AdminShopCategoryResponse> {
    const before = await this.prisma.shopCategory.findUnique({
      where: { id },
      select: SHOP_AUDIT_FIELDS,
    });
    if (!before) throw new NotFoundException();
    if (dto.name !== undefined) await this.assertShopNameFree(dto.name, id);
    const slug = dto.slug !== undefined && dto.slug !== before.slug ? dto.slug : undefined;
    if (slug && (await this.prisma.shopCategory.count({ where: { slug, id: { not: id } } }))) {
      throw slugTaken();
    }
    const replaceImage = dto.imagePublicId !== undefined;
    const image = dto.imagePublicId
      ? await this.uploads.verify(adminId, 'CATEGORY_IMAGE', dto.imagePublicId)
      : null;
    await this.uniqueGuard(
      () =>
        this.prisma.$transaction(async (tx) => {
          const attached = image
            ? await this.uploads.markAttached(image.asset, image.resource, tx)
            : null;
          const after = await tx.shopCategory.update({
            where: { id },
            data: {
              name: dto.name,
              slug,
              isActive: dto.isActive,
              ...(replaceImage && { imageAssetId: attached?.id ?? null }),
            },
            select: SHOP_AUDIT_FIELDS,
          });
          if (replaceImage && before.imageAssetId) {
            await this.uploads.release(before.imageAssetId, tx);
          }
          await this.audit.record(
            {
              actorId: adminId,
              action: `${SHOP}.update`,
              entityType: SHOP,
              entityId: id,
              before,
              after,
            },
            tx,
          );
        }),
      // Balapan: bedakan slug vs nama dengan cek ulang.
      async () =>
        slug && (await this.prisma.shopCategory.count({ where: { slug, id: { not: id } } }))
          ? slugTaken()
          : nameTaken(),
    );
    const row = (await this.listShop()).find((r) => r.id === id);
    if (!row) throw new NotFoundException();
    return row;
  }

  async reorderShop(adminId: string, ids: string[]): Promise<AdminShopCategoryResponse[]> {
    await this.prisma.$transaction(async (tx) => {
      const rows = await tx.shopCategory.findMany({
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true },
      });
      const before = rows.map((r) => r.id);
      assertCompleteOrder(ids, before);
      await this.applyOrder(tx, 'shop_categories', ids);
      await this.audit.record(
        {
          actorId: adminId,
          action: `${SHOP}.reorder`,
          entityType: SHOP,
          entityId: 'order',
          before,
          after: ids,
        },
        tx,
      );
    });
    return this.listShop();
  }

  /** 409 CATEGORY_IN_USE bila masih dipakai warung mana pun. Gambarnya ikut dihapus. */
  async deleteShop(adminId: string, id: string): Promise<void> {
    const before = await this.prisma.shopCategory.findUnique({
      where: { id },
      select: SHOP_AUDIT_FIELDS,
    });
    if (!before) throw new NotFoundException();
    const shopCount = await this.prisma.shopCategoryOnShop.count({ where: { categoryId: id } });
    if (shopCount > 0) throw shopCategoryInUse(shopCount);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.shopCategory.delete({ where: { id } });
        await this.uploads.release(before.imageAssetId, tx);
        await this.audit.record(
          { actorId: adminId, action: `${SHOP}.delete`, entityType: SHOP, entityId: id, before },
          tx,
        );
      });
    } catch (e) {
      if (isFkViolation(e)) throw shopCategoryInUse(1);
      throw e;
    }
  }

  // ───────────── Bantuan ─────────────

  private async menuRow(id: string): Promise<AdminMenuCategoryResponse> {
    const row = (await this.listMenu()).find((r) => r.id === id);
    if (!row) throw new NotFoundException();
    return row;
  }

  private async assertMenuNameFree(name: string, exceptId?: string): Promise<void> {
    const clash = await this.prisma.menuCategory.count({
      where: {
        name: { equals: name, mode: 'insensitive' },
        ...(exceptId && { id: { not: exceptId } }),
      },
    });
    if (clash) throw nameTaken();
  }

  private async assertShopNameFree(name: string, exceptId?: string): Promise<void> {
    const clash = await this.prisma.shopCategory.count({
      where: {
        name: { equals: name, mode: 'insensitive' },
        ...(exceptId && { id: { not: exceptId } }),
      },
    });
    if (clash) throw nameTaken();
  }

  /** sort_order 1..n sesuai urutan `ids` — satu UPDATE (bukan n kueri di dalam transaksi). */
  private async applyOrder(
    tx: Tx,
    table: 'menu_categories' | 'shop_categories',
    ids: string[],
  ): Promise<void> {
    if (!ids.length) return;
    await tx.$executeRaw`
      UPDATE ${Prisma.raw(`"${table}"`)} AS c
      SET sort_order = v.ord, updated_at = now()
      FROM unnest(${ids}::text[]) WITH ORDINALITY AS v(id, ord)
      WHERE c.id = v.id`;
  }

  /** P2002 (unique lower(name)/slug) karena balapan → 409 yang bermakna. */
  private async uniqueGuard<T>(
    fn: () => Promise<T>,
    onConflict: () => AppException | Promise<AppException> = nameTaken,
  ): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (isUniqueViolation(e)) throw await onConflict();
      throw e;
    }
  }
}

export function menuCategoryInUse(itemCount: number): AppException {
  return new AppException(
    ErrorCode.CATEGORY_IN_USE,
    'Kategori masih dipakai menu (termasuk riwayat menu yang dihapus). Nonaktifkan saja agar tidak bisa dipilih lagi.',
    HttpStatus.CONFLICT,
    { itemCount },
  );
}

export function shopCategoryInUse(shopCount: number): AppException {
  return new AppException(
    ErrorCode.CATEGORY_IN_USE,
    'Kategori masih dipakai warung. Nonaktifkan saja agar tidak tampil & tidak bisa dipilih lagi.',
    HttpStatus.CONFLICT,
    { shopCount },
  );
}
