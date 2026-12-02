import { NotFoundException } from '@nestjs/common';
import { AppException } from '@/common/exceptions/app.exception';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { AuditService } from '@/modules/audit/audit.service';
import type { UploadsService } from '@/modules/uploads/uploads.service';
import { CategoriesAdminService } from '../categories-admin.service';
import { MenusService } from '../menus.service';
import type { ShopsRepository } from '../shops.repository';
import { ShopsService } from '../shops.service';

const errorOf = async (p: Promise<unknown>) => p.then(() => null).catch((e: unknown) => e);
const prismaError = (code: string) =>
  Object.assign(new Error(code), { name: 'PrismaClientKnownRequestError', code });

/** UploadsService palsu: verify → aset PENDING, markAttached → aset terpasang, publicUrl → URL CDN. */
function uploadsMock() {
  const asset = { id: 'asset-new', publicId: 'antarin/test/public/category_image/admin1/x' };
  return {
    verify: jest.fn(() => Promise.resolve({ asset, resource: { format: 'webp' } })),
    markAttached: jest.fn(() => Promise.resolve({ ...asset, version: 2 })),
    release: jest.fn(() => Promise.resolve()),
    publicUrl: jest.fn((a: { publicId: string } | null | undefined) =>
      a ? `https://cdn.test/${a.publicId}` : null,
    ),
  };
}

const cat = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Kategori ${id}`,
  sortOrder: 1,
  isActive: true,
  ...extra,
});

describe('CategoriesAdminService', () => {
  function setup() {
    const tx = {
      menuCategory: {
        findMany: jest.fn(() => Promise.resolve([{ id: 'a' }, { id: 'b' }, { id: 'c' }])),
        aggregate: jest.fn(() => Promise.resolve({ _max: { sortOrder: 7 } })),
        create: jest.fn((args: { data: Record<string, unknown> }) =>
          Promise.resolve({ id: 'new', ...args.data }),
        ),
        update: jest.fn((args: { data: Record<string, unknown> }) =>
          Promise.resolve({ ...cat('a'), ...args.data }),
        ),
        delete: jest.fn(() => Promise.resolve({})),
      },
      shopCategory: {
        findMany: jest.fn(() => Promise.resolve([{ id: 's1' }, { id: 's2' }])),
        aggregate: jest.fn(() => Promise.resolve({ _max: { sortOrder: null } })),
        create: jest.fn((args: { data: Record<string, unknown> }) =>
          Promise.resolve({ id: 'snew', isActive: true, ...args.data }),
        ),
        update: jest.fn((args: { data: Record<string, unknown> }) =>
          Promise.resolve({ ...cat('s1'), slug: 'mie-bakso', ...args.data }),
        ),
        delete: jest.fn(() => Promise.resolve({})),
      },
      $executeRaw: jest.fn(() => Promise.resolve(3)),
    };
    const prisma = {
      menuCategory: {
        findUnique: jest.fn(() => Promise.resolve(cat('a'))),
        findMany: jest.fn(() => Promise.resolve([cat('a'), cat('b')])),
        count: jest.fn(() => Promise.resolve(0)),
      },
      menuItem: { count: jest.fn(() => Promise.resolve(0)) },
      shopCategory: {
        findUnique: jest.fn(() => Promise.resolve({ ...cat('s1'), slug: 'mie-bakso' })),
        findMany: jest.fn(() => Promise.resolve([])),
        count: jest.fn(() => Promise.resolve(0)),
      },
      shopCategoryOnShop: {
        count: jest.fn(() => Promise.resolve(0)),
        groupBy: jest.fn(() => Promise.resolve([])),
      },
      $queryRaw: jest.fn(() => Promise.resolve([{ category_id: 'a', items: 3n, shops: 2n }])),
      $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const audit = { record: jest.fn(() => Promise.resolve()) };
    const uploads = uploadsMock();
    const svc = new CategoriesAdminService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      uploads as unknown as UploadsService,
    );
    return { svc, prisma, tx, audit, uploads };
  }

  describe('kategori menu', () => {
    it('daftar: itemCount & shopCount dari menu yang belum dihapus (0 bila tidak dipakai)', async () => {
      const t = setup();
      await expect(t.svc.listMenu()).resolves.toEqual([
        { ...cat('a'), imageUrl: null, itemCount: 3, shopCount: 2 },
        { ...cat('b'), imageUrl: null, itemCount: 0, shopCount: 0 },
      ]);
    });

    it('tambah: ditaruh paling akhir (max + 1) & tercatat di audit', async () => {
      const t = setup();
      const res = await t.svc.createMenu('admin1', { name: 'Minuman' });
      expect(t.tx.menuCategory.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { name: 'Minuman', isActive: true, sortOrder: 8, imageAssetId: null },
        }),
      );
      expect(res).toMatchObject({
        id: 'new',
        sortOrder: 8,
        imageUrl: null,
        itemCount: 0,
        shopCount: 0,
      });
      expect(t.uploads.verify).not.toHaveBeenCalled();
      expect(t.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'menu_category.create', entityId: 'new' }),
        t.tx,
      );
    });

    it('nama sudah ada (tanpa beda huruf besar/kecil) → 409 CATEGORY_NAME_TAKEN', async () => {
      const t = setup();
      t.prisma.menuCategory.count.mockResolvedValueOnce(1);
      const err = (await errorOf(t.svc.createMenu('admin1', { name: 'MINUMAN' }))) as AppException;
      expect(err.code).toBe('CATEGORY_NAME_TAKEN');
      expect(err.getStatus()).toBe(409);
      expect(t.prisma.menuCategory.count).toHaveBeenCalledWith({
        where: { name: { equals: 'MINUMAN', mode: 'insensitive' } },
      });
      expect(t.tx.menuCategory.create).not.toHaveBeenCalled();
    });

    it('balapan unique index (P2002) → 409 CATEGORY_NAME_TAKEN', async () => {
      const t = setup();
      t.tx.menuCategory.create.mockRejectedValueOnce(prismaError('P2002'));
      const err = (await errorOf(t.svc.createMenu('admin1', { name: 'Minuman' }))) as AppException;
      expect(err.code).toBe('CATEGORY_NAME_TAKEN');
    });

    it('ubah nama: cek bentrok mengecualikan dirinya; 404 bila tidak ada', async () => {
      const t = setup();
      await t.svc.updateMenu('admin1', 'a', { name: 'Nasi' });
      expect(t.prisma.menuCategory.count).toHaveBeenCalledWith({
        where: { name: { equals: 'Nasi', mode: 'insensitive' }, id: { not: 'a' } },
      });
      expect(t.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'menu_category.update', entityId: 'a' }),
        t.tx,
      );
      t.prisma.menuCategory.findUnique.mockResolvedValueOnce(null as never);
      expect(await errorOf(t.svc.updateMenu('admin1', 'x', { isActive: false }))).toBeInstanceOf(
        NotFoundException,
      );
    });

    describe('gambar kategori (CATEGORY_IMAGE)', () => {
      it('tambah dengan gambar: diverifikasi milik admin, ditandai terpakai di transaksi, imageUrl', async () => {
        const t = setup();
        const res = await t.svc.createMenu('admin1', { name: 'Minuman', imagePublicId: 'pid1' });
        expect(t.uploads.verify).toHaveBeenCalledWith('admin1', 'CATEGORY_IMAGE', 'pid1');
        expect(t.uploads.markAttached).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'asset-new' }),
          expect.anything(),
          t.tx,
        );
        expect(t.tx.menuCategory.create).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ imageAssetId: 'asset-new' }) }),
        );
        expect(res.imageUrl).toBe('https://cdn.test/antarin/test/public/category_image/admin1/x');
      });

      it('unggahan tidak valid → error verify diteruskan, kategori tidak dibuat', async () => {
        const t = setup();
        t.uploads.verify.mockRejectedValueOnce(new Error('UPLOAD_INVALID'));
        await expect(
          t.svc.createMenu('admin1', { name: 'Minuman', imagePublicId: 'bad' }),
        ).rejects.toThrow('UPLOAD_INVALID');
        expect(t.tx.menuCategory.create).not.toHaveBeenCalled();
      });

      it('ganti gambar: aset baru dipasang, aset lama dilepas (dihapus dari Cloudinary)', async () => {
        const t = setup();
        t.prisma.menuCategory.findUnique.mockResolvedValueOnce(
          cat('a', { imageAssetId: 'asset-old' }),
        );
        await t.svc.updateMenu('admin1', 'a', { imagePublicId: 'pid2' });
        expect(t.tx.menuCategory.update).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ imageAssetId: 'asset-new' }) }),
        );
        expect(t.uploads.release).toHaveBeenCalledWith('asset-old', t.tx);
      });

      it('imagePublicId null → gambar dihapus; tidak dikirim → gambar tetap', async () => {
        const t = setup();
        t.prisma.menuCategory.findUnique.mockResolvedValue(cat('a', { imageAssetId: 'asset-old' }));
        await t.svc.updateMenu('admin1', 'a', { imagePublicId: null });
        expect(t.uploads.verify).not.toHaveBeenCalled();
        expect(t.tx.menuCategory.update).toHaveBeenLastCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ imageAssetId: null }) }),
        );
        expect(t.uploads.release).toHaveBeenCalledWith('asset-old', t.tx);

        t.uploads.release.mockClear();
        await t.svc.updateMenu('admin1', 'a', { name: 'Minuman segar' });
        const data = (t.tx.menuCategory.update.mock.calls.at(-1)![0] as { data: object }).data;
        expect(data).not.toHaveProperty('imageAssetId');
        expect(t.uploads.release).not.toHaveBeenCalled();
      });

      it('hapus kategori → gambarnya ikut dilepas', async () => {
        const t = setup();
        t.prisma.menuCategory.findUnique.mockResolvedValueOnce(
          cat('a', { imageAssetId: 'asset-old' }),
        );
        await t.svc.deleteMenu('admin1', 'a');
        expect(t.uploads.release).toHaveBeenCalledWith('asset-old', t.tx);
      });
    });

    it('urutan tidak lengkap → 400 VALIDATION_ERROR, tidak ada yang diubah', async () => {
      const t = setup();
      const err = (await errorOf(t.svc.reorderMenu('admin1', ['a', 'b']))) as AppException;
      expect(err.code).toBe('VALIDATION_ERROR');
      expect(t.tx.$executeRaw).not.toHaveBeenCalled();
      expect(t.audit.record).not.toHaveBeenCalled();
    });

    it('urutan lengkap → satu UPDATE + audit reorder (sebelum/sesudah)', async () => {
      const t = setup();
      await t.svc.reorderMenu('admin1', ['c', 'a', 'b']);
      expect(t.tx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(t.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'menu_category.reorder',
          before: ['a', 'b', 'c'],
          after: ['c', 'a', 'b'],
        }),
        t.tx,
      );
    });

    it('hapus: dirujuk menu (termasuk yang dihapus) → 409 CATEGORY_IN_USE', async () => {
      const t = setup();
      t.prisma.menuItem.count.mockResolvedValueOnce(2);
      const err = (await errorOf(t.svc.deleteMenu('admin1', 'a'))) as AppException;
      expect(err.code).toBe('CATEGORY_IN_USE');
      expect(err.getStatus()).toBe(409);
      expect(err.details).toEqual({ itemCount: 2 });
      // tanpa filter deletedAt: menu terhapus tetap merujuk kategori (FK)
      expect(t.prisma.menuItem.count).toHaveBeenCalledWith({ where: { categoryId: 'a' } });
      expect(t.tx.menuCategory.delete).not.toHaveBeenCalled();
    });

    it('hapus: tidak dipakai → terhapus + audit; balapan FK (P2003) → 409', async () => {
      const t = setup();
      await t.svc.deleteMenu('admin1', 'a');
      expect(t.tx.menuCategory.delete).toHaveBeenCalledWith({ where: { id: 'a' } });
      expect(t.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'menu_category.delete', entityId: 'a' }),
        t.tx,
      );
      t.tx.menuCategory.delete.mockRejectedValueOnce(prismaError('P2003'));
      expect(((await errorOf(t.svc.deleteMenu('admin1', 'a'))) as AppException).code).toBe(
        'CATEGORY_IN_USE',
      );
    });
  });

  describe('kategori warung', () => {
    it('slug otomatis dari nama bila kosong; sortOrder pertama = 1', async () => {
      const t = setup();
      const res = await t.svc.createShop('admin1', { name: 'Sate & Bakaran' });
      expect(t.tx.shopCategory.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            name: 'Sate & Bakaran',
            slug: 'sate-dan-bakaran',
            sortOrder: 1,
            imageAssetId: null,
          },
        }),
      );
      expect(res).toMatchObject({ slug: 'sate-dan-bakaran', imageUrl: null, shopCount: 0 });
      expect(t.uploads.verify).not.toHaveBeenCalled();
      expect(t.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'shop_category.create' }),
        t.tx,
      );
    });

    it('slug manual dipakai apa adanya; slug sudah ada → 409 CATEGORY_SLUG_TAKEN', async () => {
      const t = setup();
      t.prisma.shopCategory.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
      const err = (await errorOf(
        t.svc.createShop('admin1', { name: 'Mie', slug: 'mie-bakso' }),
      )) as AppException;
      expect(err.code).toBe('CATEGORY_SLUG_TAKEN');
      expect(t.prisma.shopCategory.count).toHaveBeenLastCalledWith({
        where: { slug: 'mie-bakso' },
      });
    });

    it('ubah slug manual → disimpan apa adanya, dicek unik selain dirinya sendiri', async () => {
      const t = setup();
      t.prisma.shopCategory.findMany.mockResolvedValue([
        { ...cat('s1'), slug: 'mie-bakso' },
      ] as never);
      await t.svc.updateShop('admin1', 's1', { slug: 'mie-dan-bakso' });
      expect(t.prisma.shopCategory.count).toHaveBeenCalledWith({
        where: { slug: 'mie-dan-bakso', id: { not: 's1' } },
      });
      expect(t.tx.shopCategory.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ slug: 'mie-dan-bakso' }) }),
      );
      expect(t.audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          before: expect.objectContaining({ slug: 'mie-bakso' }),
          after: expect.objectContaining({ slug: 'mie-dan-bakso' }),
        }),
        t.tx,
      );
    });

    it('ubah slug ke slug kategori lain → 409 CATEGORY_SLUG_TAKEN, tidak ada yang diubah', async () => {
      const t = setup();
      t.prisma.shopCategory.count.mockResolvedValueOnce(1);
      const err = (await errorOf(
        t.svc.updateShop('admin1', 's1', { slug: 'seafood' }),
      )) as AppException;
      expect(err.code).toBe('CATEGORY_SLUG_TAKEN');
      expect(t.tx.shopCategory.update).not.toHaveBeenCalled();
    });

    it('slug sama dengan sekarang / tidak dikirim → slug tidak disentuh', async () => {
      const t = setup();
      t.prisma.shopCategory.findMany.mockResolvedValue([
        { ...cat('s1'), slug: 'mie-bakso' },
      ] as never);
      await t.svc.updateShop('admin1', 's1', { slug: 'mie-bakso' });
      await t.svc.updateShop('admin1', 's1', { isActive: false });
      expect(t.prisma.shopCategory.count).not.toHaveBeenCalled();
      for (const [args] of t.tx.shopCategory.update.mock.calls as [{ data: object }][]) {
        expect(args.data).toMatchObject({ slug: undefined });
      }
    });

    it('nama sudah ada → 409 CATEGORY_NAME_TAKEN', async () => {
      const t = setup();
      t.prisma.shopCategory.count.mockResolvedValueOnce(1);
      const err = (await errorOf(t.svc.createShop('admin1', { name: 'Seafood' }))) as AppException;
      expect(err.code).toBe('CATEGORY_NAME_TAKEN');
    });

    it('nama tanpa huruf/angka & tanpa slug → 400 VALIDATION_ERROR (field slug)', async () => {
      const t = setup();
      const err = (await errorOf(t.svc.createShop('admin1', { name: '!!!' }))) as AppException;
      expect(err.code).toBe('VALIDATION_ERROR');
      expect(err.details).toEqual([{ field: 'slug', messages: [expect.any(String)] }]);
    });

    it('hapus: masih dipakai warung → 409 CATEGORY_IN_USE { shopCount }', async () => {
      const t = setup();
      t.prisma.shopCategoryOnShop.count.mockResolvedValueOnce(4);
      const err = (await errorOf(t.svc.deleteShop('admin1', 's1'))) as AppException;
      expect(err.code).toBe('CATEGORY_IN_USE');
      expect(err.details).toEqual({ shopCount: 4 });
      expect(t.tx.shopCategory.delete).not.toHaveBeenCalled();
    });

    describe('gambar kategori warung (CATEGORY_IMAGE)', () => {
      const shopRow = (extra: Record<string, unknown> = {}) =>
        ({ ...cat('s1'), slug: 'mie-bakso', ...extra }) as never;

      it('tambah dengan gambar: diverifikasi milik admin, ditandai terpakai, imageUrl', async () => {
        const t = setup();
        const res = await t.svc.createShop('admin1', { name: 'Kopi', imagePublicId: 'pid1' });
        expect(t.uploads.verify).toHaveBeenCalledWith('admin1', 'CATEGORY_IMAGE', 'pid1');
        expect(t.uploads.markAttached).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'asset-new' }),
          expect.anything(),
          t.tx,
        );
        expect(t.tx.shopCategory.create).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ imageAssetId: 'asset-new' }) }),
        );
        expect(res.imageUrl).toBe('https://cdn.test/antarin/test/public/category_image/admin1/x');
      });

      it('ganti gambar: aset baru dipasang, aset lama dilepas', async () => {
        const t = setup();
        t.prisma.shopCategory.findUnique.mockResolvedValueOnce(
          shopRow({ imageAssetId: 'asset-old' }),
        );
        t.prisma.shopCategory.findMany.mockResolvedValueOnce([shopRow()]);
        await t.svc.updateShop('admin1', 's1', { imagePublicId: 'pid2' });
        expect(t.tx.shopCategory.update).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ imageAssetId: 'asset-new' }) }),
        );
        expect(t.uploads.release).toHaveBeenCalledWith('asset-old', t.tx);
      });

      it('imagePublicId null → gambar dihapus; tidak dikirim → gambar tetap', async () => {
        const t = setup();
        t.prisma.shopCategory.findUnique.mockResolvedValue(shopRow({ imageAssetId: 'asset-old' }));
        t.prisma.shopCategory.findMany.mockResolvedValue([shopRow()]);
        await t.svc.updateShop('admin1', 's1', { imagePublicId: null });
        expect(t.uploads.verify).not.toHaveBeenCalled();
        expect(t.tx.shopCategory.update).toHaveBeenLastCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ imageAssetId: null }) }),
        );
        expect(t.uploads.release).toHaveBeenCalledWith('asset-old', t.tx);

        t.uploads.release.mockClear();
        await t.svc.updateShop('admin1', 's1', { name: 'Mie & bakso' });
        const data = (t.tx.shopCategory.update.mock.calls.at(-1)![0] as { data: object }).data;
        expect(data).not.toHaveProperty('imageAssetId');
        expect(t.uploads.release).not.toHaveBeenCalled();
      });

      it('hapus kategori warung → gambarnya ikut dilepas', async () => {
        const t = setup();
        t.prisma.shopCategory.findUnique.mockResolvedValueOnce(
          shopRow({ imageAssetId: 'asset-old' }),
        );
        await t.svc.deleteShop('admin1', 's1');
        expect(t.tx.shopCategory.delete).toHaveBeenCalledWith({ where: { id: 's1' } });
        expect(t.uploads.release).toHaveBeenCalledWith('asset-old', t.tx);
      });
    });

    it('urutan dengan id ganda → 400 VALIDATION_ERROR', async () => {
      const t = setup();
      const err = (await errorOf(t.svc.reorderShop('admin1', ['s1', 's1']))) as AppException;
      expect(err.code).toBe('VALIDATION_ERROR');
      expect(t.tx.$executeRaw).not.toHaveBeenCalled();
    });
  });
});

describe('MenusService – kategori menu global', () => {
  function setup() {
    const tx = {
      menuItem: {
        create: jest.fn((args: { data: Record<string, unknown> }) =>
          Promise.resolve({ id: 'item1', photo: null, ...args.data }),
        ),
        update: jest.fn((args: { data: Record<string, unknown> }) =>
          Promise.resolve({ id: 'item1', photo: null, ...args.data }),
        ),
      },
    };
    const prisma = {
      menuCategory: {
        findUnique: jest.fn(() => Promise.resolve({ id: 'cat1', isActive: true })),
        findMany: jest.fn(() => Promise.resolve([])),
      },
      menuItem: {
        findFirst: jest.fn(() =>
          Promise.resolve({ id: 'item1', shopId: 'shop1', categoryId: 'old', photoAssetId: null }),
        ),
      },
      $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const shops = {
      getOwnedShopId: jest.fn(() => Promise.resolve('shop1')),
      menuItemResponse: jest.fn((i: unknown) => i),
    } as unknown as ShopsService;
    const svc = new MenusService(
      prisma as unknown as PrismaService,
      shops,
      uploadsMock() as unknown as UploadsService,
    );
    return { svc, prisma, tx };
  }

  it('pilihan kategori: hanya aktif, urut sortOrder lalu nama, bentuk { id, name, imageUrl }', async () => {
    const t = setup();
    t.prisma.menuCategory.findMany.mockResolvedValueOnce([
      { id: 'b', name: 'Nasi', sortOrder: 2, image: null },
      { id: 'a', name: 'Camilan', sortOrder: 2, image: { publicId: 'p/camilan' } },
      { id: 'c', name: 'Makanan utama', sortOrder: 1, image: null },
    ] as never);
    await expect(t.svc.categoryOptions()).resolves.toEqual([
      { id: 'c', name: 'Makanan utama', imageUrl: null },
      { id: 'a', name: 'Camilan', imageUrl: 'https://cdn.test/p/camilan' },
      { id: 'b', name: 'Nasi', imageUrl: null },
    ]);
    expect(t.prisma.menuCategory.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { isActive: true } }),
    );
  });

  it('tambah menu: kategori tidak ada → 400 MENU_CATEGORY_INVALID', async () => {
    const t = setup();
    t.prisma.menuCategory.findUnique.mockResolvedValueOnce(null as never);
    const err = (await errorOf(
      t.svc.createItem('owner1', { categoryId: 'nope', name: 'Es teh', price: 5000 }),
    )) as AppException;
    expect(err.code).toBe('MENU_CATEGORY_INVALID');
    expect(err.getStatus()).toBe(400);
    expect(t.tx.menuItem.create).not.toHaveBeenCalled();
  });

  it('tambah menu: kategori nonaktif → 400; aktif → dibuat', async () => {
    const t = setup();
    t.prisma.menuCategory.findUnique.mockResolvedValueOnce({ id: 'cat1', isActive: false });
    const dto = { categoryId: 'cat1', name: 'Es teh', price: 5000 };
    expect(((await errorOf(t.svc.createItem('owner1', dto))) as AppException).code).toBe(
      'MENU_CATEGORY_INVALID',
    );
    await t.svc.createItem('owner1', dto);
    expect(t.tx.menuItem.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ shopId: 'shop1', categoryId: 'cat1' }),
      }),
    );
  });

  it('ubah menu: kategori tidak diganti (walau kini nonaktif) → tidak dicek, tetap tersimpan', async () => {
    const t = setup();
    await t.svc.updateItem('owner1', 'item1', { categoryId: 'old', name: 'Es teh manis' });
    await t.svc.updateItem('owner1', 'item1', { price: 6000 });
    expect(t.prisma.menuCategory.findUnique).not.toHaveBeenCalled();
    expect(t.tx.menuItem.update).toHaveBeenCalledTimes(2);
  });

  it('ubah menu: ganti ke kategori nonaktif → 400 MENU_CATEGORY_INVALID', async () => {
    const t = setup();
    t.prisma.menuCategory.findUnique.mockResolvedValueOnce({ id: 'cat2', isActive: false });
    const err = (await errorOf(
      t.svc.updateItem('owner1', 'item1', { categoryId: 'cat2' }),
    )) as AppException;
    expect(err.code).toBe('MENU_CATEGORY_INVALID');
    expect(t.tx.menuItem.update).not.toHaveBeenCalled();
  });
});

describe('ShopsService.resolveCategoryIds – kategori warung aktif / sudah terpasang', () => {
  function setup(found: string[]) {
    const repo = {
      selectableCategoryIdsBySlugs: jest.fn(() => Promise.resolve(found)),
    } as unknown as ShopsRepository;
    const svc = new ShopsService(repo, {} as never, {} as never, {} as never);
    return { svc, repo };
  }

  it('semua slug boleh dipilih → id', async () => {
    const t = setup(['id1', 'id2']);
    await expect(t.svc.resolveCategoryIds(['a', 'b'], 'shop1')).resolves.toEqual(['id1', 'id2']);
    expect(t.repo.selectableCategoryIdsBySlugs).toHaveBeenCalledWith(['a', 'b'], 'shop1');
  });

  it('ada slug nonaktif (belum terpasang) / tak dikenal → 400 VALIDATION_ERROR categorySlugs', async () => {
    const t = setup(['id1']);
    const err = (await errorOf(t.svc.resolveCategoryIds(['a', 'b']))) as AppException;
    expect(err.code).toBe('VALIDATION_ERROR');
    expect((err.details as { field: string }[])[0].field).toBe('categorySlugs');
  });
});
