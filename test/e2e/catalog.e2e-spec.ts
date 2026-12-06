import request from 'supertest';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { OrderStatus } from '@/infrastructure/prisma/generated/enums';
import { ShopsService } from '@/modules/shops/shops.service';
import { AppException } from '@/common/exceptions/app.exception';
import { registerAndVerify, uniqueEmail } from '../utils/auth-helpers';
import { createTestApp } from '../utils/create-test-app';
import {
  type Ctx,
  type RegisteredPartner,
  activeMerchant,
  createAdmin,
  fakeUpload,
  menuCategoryId,
  offsetKm,
  randomBase,
  registerMerchant,
  SETUP_TIMEOUT_MS,
} from '../utils/partner-helpers';

interface ListItem {
  id: string;
  name: string;
  distanceKm: number;
  isFavorite: boolean;
  openState: { isOpen: boolean; reason: string | null; nextOpenAt: string | null };
}

describe('Katalog: warung terdekat, detail, menu, favorit (e2e)', () => {
  let ctx: Ctx;
  let admin: string;
  let base: { lat: number; lng: number };
  let near: RegisteredPartner; // ±1 km, mie & bakso, aktif
  let near2: RegisteredPartner; // ±2 km, kopi & minuman, aktif
  let far: RegisteredPartner; // ±20 km, aktif
  let inactive: RegisteredPartner; // ±1 km, belum disetujui
  let shopIds: Record<string, string>;
  let customerToken: string;
  let customerEmail: string;
  let bakmiItemId: string; // menu rekomendasi warung `near` (diisi di blok menu)
  const http = () => request(ctx.app.getHttpServer());

  const list = async (query: Record<string, string | number | boolean>, token?: string) => {
    const req = http()
      .get('/api/v1/shops')
      .query({ lat: base.lat, lng: base.lng, ...query });
    if (token) void req.set('Authorization', token);
    const res = await req.expect(200);
    return res.body as { items: ListItem[]; openCount: number; meta: { total: number } };
  };
  const ours = (items: ListItem[]) => items.filter((i) => Object.values(shopIds).includes(i.id));

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await createAdmin(ctx);
    base = randomBase();
    near = await activeMerchant(ctx, admin, {
      name: 'Bakmi Jaya Uji',
      location: offsetKm(base, 1),
      categorySlugs: ['mie-bakso'],
    });
    near2 = await activeMerchant(ctx, admin, {
      name: 'Kopi Senja Uji',
      location: offsetKm(base, 2),
      categorySlugs: ['kopi-minuman'],
    });
    far = await activeMerchant(ctx, admin, {
      name: 'Warung Jauh Uji',
      location: offsetKm(base, 20),
    });
    inactive = await registerMerchant(ctx, {
      name: 'Belum Aktif Uji',
      location: offsetKm(base, 1),
    });
    const ids = async (m: RegisteredPartner) =>
      (await http().get('/api/v1/merchant/shop').set('Authorization', m.token).expect(200)).body
        .id as string;
    shopIds = {
      near: await ids(near),
      near2: await ids(near2),
      far: await ids(far),
      inactive: await ids(inactive),
    };
    const customer = await registerAndVerify(http, ctx.mail, 'katalog');
    customerEmail = customer.email;
    customerToken = `Bearer ${customer.login.body.accessToken as string}`;
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    await ctx?.app.close();
  });

  it('AC: radius memakai PostGIS (ST_DWithin) — jauh & belum aktif tidak tampil; urut jarak', async () => {
    const r = await list({ radiusKm: 5 });
    const found = ours(r.items);
    expect(found.map((i) => i.id)).toEqual([shopIds.near, shopIds.near2]);
    expect(found[0].distanceKm).toBeCloseTo(1, 0);
    expect(found[1].distanceKm).toBeCloseTo(2, 0);
    expect(found.every((i) => i.openState.isOpen)).toBe(true);

    const wide = await list({ radiusKm: 15 });
    expect(ours(wide.items).map((i) => i.id)).not.toContain(shopIds.far); // 20 km
  });

  it('filter kategori & pencarian nama warung/menu (wildcard di-escape)', async () => {
    expect(ours((await list({ category: 'kopi-minuman' })).items).map((i) => i.id)).toEqual([
      shopIds.near2,
    ]);
    expect(ours((await list({ q: 'Bakmi Jaya' })).items).map((i) => i.id)).toEqual([shopIds.near]);
    expect(ours((await list({ q: '%%' })).items)).toEqual([]);
  });

  it('filter minRating 3.5 / 4 / 4.5 (desimal tidak 500); warung tanpa rating tidak ikut', async () => {
    const prisma = ctx.app.get(PrismaService);
    const rate = (id: string, ratingSum: number, ratingCount: number) =>
      prisma.shop.update({ where: { id }, data: { ratingSum, ratingCount } });
    await rate(shopIds.near, 19, 5); // 3.8
    await rate(shopIds.near2, 23, 5); // 4.6
    try {
      const ids = async (minRating: number) =>
        ours((await list({ radiusKm: 5, minRating })).items).map((i) => i.id);
      expect(await ids(3.5)).toEqual([shopIds.near, shopIds.near2]);
      expect(await ids(4)).toEqual([shopIds.near2]);
      expect(await ids(4.5)).toEqual([shopIds.near2]);
      await rate(shopIds.near2, 0, 0);
      expect(await ids(3.5)).toEqual([shopIds.near]);
    } finally {
      await rate(shopIds.near, 0, 0);
      await rate(shopIds.near2, 0, 0);
    }
  });

  describe('menu merchant (M04/M05) & detail warung (03)', () => {
    let itemId: string;
    let soldOutId: string;

    it('kategori global & menu: harga integer, foto CDN, habis, rekomendasi', async () => {
      const t = near.token;
      // Kategori menu global (dikelola admin); merchant hanya memilih.
      const mieId = await menuCategoryId(ctx, t, 'Mie & bakso');
      const minumId = await menuCategoryId(ctx, t, 'Minuman');
      await http()
        .post('/api/v1/merchant/menu-categories')
        .set('Authorization', t)
        .send({ name: 'Buatan merchant' })
        .expect(404);

      const photo = await fakeUpload(ctx, () =>
        http()
          .post('/api/v1/uploads/signature')
          .set('Authorization', t)
          .send({ purpose: 'MENU_PHOTO' }),
      );
      const item = await http()
        .post('/api/v1/merchant/menu-items')
        .set('Authorization', t)
        .send({
          categoryId: mieId,
          name: 'Bakmi ayam pangsit',
          price: 27500,
          isRecommended: true,
          photoPublicId: photo,
        })
        .expect(201);
      itemId = item.body.id as string;
      bakmiItemId = itemId;
      expect(item.body.photoUrl).toContain('f_auto,q_auto,c_limit,w_480');

      const bad = await http()
        .post('/api/v1/merchant/menu-items')
        .set('Authorization', t)
        .send({ categoryId: mieId, name: 'Murah', price: 1.5 })
        .expect(400);
      expect(bad.body.code).toBe('VALIDATION_ERROR');

      const tea = await http()
        .post('/api/v1/merchant/menu-items')
        .set('Authorization', t)
        .send({ categoryId: minumId, name: 'Es teh manis', price: 6000 })
        .expect(201);
      soldOutId = tea.body.id as string;
      await http()
        .patch(`/api/v1/merchant/menu-items/${soldOutId}/availability`)
        .set('Authorization', t)
        .send({ isAvailable: false })
        .expect(200);

      // GET /merchant/menu: hanya kategori berisi menu warung ini, urut sortOrder global
      const menu = await http().get('/api/v1/merchant/menu').set('Authorization', t).expect(200);
      expect((menu.body as { name: string }[]).map((c) => c.name)).toEqual([
        'Mie & bakso',
        'Minuman',
      ]);
    });

    it('admin: kategori menu global – tambah, nonaktifkan, hapus (409 bila dipakai)', async () => {
      const t = near.token;
      const name = `Uji ${Date.now().toString(36)}`;
      const created = await http()
        .post('/api/v1/admin/menu-categories')
        .set('Authorization', admin)
        .send({ name })
        .expect(201);
      expect(created.body).toMatchObject({ name, isActive: true, itemCount: 0, shopCount: 0 });
      const id = created.body.id as string;
      const dup = await http()
        .post('/api/v1/admin/menu-categories')
        .set('Authorization', admin)
        .send({ name: name.toUpperCase() })
        .expect(409);
      expect(dup.body.code).toBe('CATEGORY_NAME_TAKEN');

      const item = await http()
        .post('/api/v1/merchant/menu-items')
        .set('Authorization', t)
        .send({ categoryId: id, name: 'Menu kategori uji', price: 9000 })
        .expect(201);
      await http()
        .patch(`/api/v1/admin/menu-categories/${id}`)
        .set('Authorization', admin)
        .send({ isActive: false })
        .expect(200);
      const options = await http()
        .get('/api/v1/merchant/menu-categories')
        .set('Authorization', t)
        .expect(200);
      expect((options.body as { id: string }[]).map((c) => c.id)).not.toContain(id);
      const invalid = await http()
        .post('/api/v1/merchant/menu-items')
        .set('Authorization', t)
        .send({ categoryId: id, name: 'Menu baru', price: 9000 })
        .expect(400);
      expect(invalid.body.code).toBe('MENU_CATEGORY_INVALID');
      // Mempertahankan kategori nonaktif yang sudah terpasang tetap boleh
      await http()
        .patch(`/api/v1/merchant/menu-items/${item.body.id as string}`)
        .set('Authorization', t)
        .send({ categoryId: id, price: 9500 })
        .expect(200);

      const order = (
        await http().get('/api/v1/admin/menu-categories').set('Authorization', admin).expect(200)
      ).body as { id: string }[];
      const bad = await http()
        .put('/api/v1/admin/menu-categories/order')
        .set('Authorization', admin)
        .send({ ids: order.slice(1).map((c) => c.id) })
        .expect(400);
      expect(bad.body.code).toBe('VALIDATION_ERROR');

      // Dipakai menu (walau sudah dihapus) → 409; nonaktifkan saja
      await http()
        .delete(`/api/v1/merchant/menu-items/${item.body.id as string}`)
        .set('Authorization', t)
        .expect(204);
      const inUse = await http()
        .delete(`/api/v1/admin/menu-categories/${id}`)
        .set('Authorization', admin)
        .expect(409);
      expect(inUse.body.code).toBe('CATEGORY_IN_USE');
    });

    it('admin: gambar kategori menu (CATEGORY_IMAGE) – opsional, tampil ke merchant & pelanggan, ganti/hapus', async () => {
      const t = near.token;
      const sign = (token: string) => () =>
        http()
          .post('/api/v1/uploads/signature')
          .set('Authorization', token)
          .send({ purpose: 'CATEGORY_IMAGE' });
      // Hanya admin yang boleh mengunggah gambar kategori
      const forbidden = await sign(t)().expect(403);
      expect(forbidden.body.code).toBe('UPLOAD_PURPOSE_FORBIDDEN');

      const first = await fakeUpload(ctx, sign(admin), { format: 'webp' });
      const name = `Gambar ${Date.now().toString(36)}`;
      const created = await http()
        .post('/api/v1/admin/menu-categories')
        .set('Authorization', admin)
        .send({ name, imagePublicId: first })
        .expect(201);
      expect(created.body.imageUrl).toEqual(expect.stringContaining(first));
      const id = created.body.id as string;

      const options = await http()
        .get('/api/v1/merchant/menu-categories')
        .set('Authorization', t)
        .expect(200);
      expect(
        (options.body as { id: string; imageUrl: string | null }[]).find((c) => c.id === id),
      ).toMatchObject({ imageUrl: expect.stringContaining(first) });
      // Publik (tanpa login, filter layar 02): isi sama dengan pilihan merchant.
      const publicOptions = await http().get('/api/v1/menu-categories').expect(200);
      expect(publicOptions.body).toEqual(options.body);
      const item = await http()
        .post('/api/v1/merchant/menu-items')
        .set('Authorization', t)
        .send({ categoryId: id, name: 'Menu bergambar', price: 7000 })
        .expect(201);
      const detail = await http().get(`/api/v1/shops/${shopIds.near}`).expect(200);
      expect(
        (detail.body.menu as { id: string; imageUrl: string | null }[]).find((c) => c.id === id),
      ).toMatchObject({ imageUrl: expect.stringContaining(first) });
      // Dihapus lagi agar test berikutnya (detail & terlaris warung ini) tidak ikut terpengaruh.
      await http()
        .delete(`/api/v1/merchant/menu-items/${item.body.id as string}`)
        .set('Authorization', t)
        .expect(204);

      // Unggahan yang sama tidak bisa dipakai dua kali; ganti → aset lama dilepas
      const reused = await http()
        .post('/api/v1/admin/menu-categories')
        .set('Authorization', admin)
        .send({ name: `${name} 2`, imagePublicId: first })
        .expect(400);
      expect(reused.body.code).toBe('UPLOAD_INVALID');
      const second = await fakeUpload(ctx, sign(admin));
      const replaced = await http()
        .patch(`/api/v1/admin/menu-categories/${id}`)
        .set('Authorization', admin)
        .send({ imagePublicId: second })
        .expect(200);
      expect(replaced.body.imageUrl).toEqual(expect.stringContaining(second));
      expect(
        await ctx.app.get(PrismaService).uploadedAsset.count({ where: { publicId: first } }),
      ).toBe(0);

      // Ubah nama tanpa imagePublicId → gambar tetap; null → dihapus
      const renamed = await http()
        .patch(`/api/v1/admin/menu-categories/${id}`)
        .set('Authorization', admin)
        .send({ name: `${name} baru` })
        .expect(200);
      expect(renamed.body.imageUrl).toEqual(expect.stringContaining(second));
      const cleared = await http()
        .patch(`/api/v1/admin/menu-categories/${id}`)
        .set('Authorization', admin)
        .send({ imagePublicId: null })
        .expect(200);
      expect(cleared.body.imageUrl).toBeNull();
      expect(
        await ctx.app.get(PrismaService).uploadedAsset.count({ where: { publicId: second } }),
      ).toBe(0);
    });

    it('pencarian menemukan warung lewat nama menu', async () => {
      expect(ours((await list({ q: 'pangsit' })).items).map((i) => i.id)).toEqual([shopIds.near]);
    });

    it('detail publik: menu per kategori, label Habis, rekomendasi, jarak', async () => {
      const d = await http()
        .get(`/api/v1/shops/${shopIds.near}`)
        .query({ lat: base.lat, lng: base.lng })
        .expect(200);
      expect(d.body.name).toBe('Bakmi Jaya Uji');
      expect(d.body.distanceKm).toBeCloseTo(1, 0);
      expect((d.body.menu as { name: string }[]).map((c) => c.name)).toEqual([
        'Mie & bakso',
        'Minuman',
      ]);
      expect((d.body.recommended as { id: string }[]).map((i) => i.id)).toEqual([itemId]);
      const tea = d.body.menu[1].items[0];
      expect(tea).toMatchObject({ name: 'Es teh manis', price: 6000, isAvailable: false });
      await http().get(`/api/v1/shops/${shopIds.inactive}`).expect(404);
    });

    it('AC: warung tutup tidak bisa dipesan; menu habis ditolak; menu tetap terlihat', async () => {
      const shops = ctx.app.get(ShopsService);
      await expect(shops.assertOrderable(shopIds.near, [itemId])).resolves.toBeUndefined();
      await expect(shops.assertOrderable(shopIds.near, [soldOutId])).rejects.toMatchObject({
        code: 'MENU_ITEM_UNAVAILABLE',
      });

      await http()
        .patch('/api/v1/merchant/shop/status')
        .set('Authorization', near.token)
        .send({ opStatus: 'CLOSED' })
        .expect(200);
      const err = await shops.assertOrderable(shopIds.near, [itemId]).catch((e: AppException) => e);
      expect(err).toMatchObject({ code: 'SHOP_CLOSED', details: { reason: 'MANUAL_CLOSED' } });

      const d = await http().get(`/api/v1/shops/${shopIds.near}`).expect(200);
      expect(d.body.openState).toMatchObject({ isOpen: false, reason: 'MANUAL_CLOSED' });
      expect(d.body.menu[0].items.length).toBeGreaterThan(0); // 03b: menu tetap bisa dilihat

      // Warung buka tampil lebih dulu
      const r = ours((await list({ radiusKm: 5 })).items);
      expect(r.map((i) => i.id)).toEqual([shopIds.near2, shopIds.near]);

      await http()
        .patch('/api/v1/merchant/shop/status')
        .set('Authorization', near.token)
        .send({ opStatus: 'OPEN' })
        .expect(200);
    });

    it('di luar jam operasional → OUTSIDE_HOURS + nextOpenAt', async () => {
      const now = new Date(Date.now() + 7 * 3600_000); // WIB
      const isoToday = ((now.getUTCDay() + 6) % 7) + 1;
      const tomorrow = (isoToday % 7) + 1;
      await http()
        .put('/api/v1/merchant/shop/hours')
        .set('Authorization', near2.token)
        .send({ hours: [{ dayOfWeek: tomorrow, open: '08:00', close: '21:00' }] })
        .expect(200);
      const d = await http().get(`/api/v1/shops/${shopIds.near2}`).expect(200);
      expect(d.body.openState).toMatchObject({ isOpen: false, reason: 'OUTSIDE_HOURS' });
      expect(new Date(d.body.openState.nextOpenAt as string).getTime()).toBeGreaterThan(Date.now());
    });

    it('anti-IDOR: merchant lain tidak bisa mengubah menu (404); pelanggan tidak bisa akses /merchant (403)', async () => {
      await http()
        .patch(`/api/v1/merchant/menu-items/${itemId}`)
        .set('Authorization', far.token)
        .send({ price: 1000 })
        .expect(404);
      await http()
        .delete(`/api/v1/merchant/menu-items/${itemId}`)
        .set('Authorization', far.token)
        .expect(404);
      await http().get('/api/v1/merchant/shop').set('Authorization', customerToken).expect(403);
    });

    it('menu dihapus (soft) tidak tampil lagi', async () => {
      await http()
        .delete(`/api/v1/merchant/menu-items/${soldOutId}`)
        .set('Authorization', near.token)
        .expect(204);
      const d = await http().get(`/api/v1/shops/${shopIds.near}`).expect(200);
      const names = (d.body.menu as { items: { id: string }[] }[]).flatMap((c) =>
        c.items.map((i) => i.id),
      );
      expect(names).not.toContain(soldOutId);
    });
  });

  describe('pilihan terlaris (01)', () => {
    interface BestMenu {
      menuItemId: string;
      name: string;
      photoUrl: string | null;
      price: number;
      specialPrice: number | null;
      specialPromoTitle: string | null;
      isAvailable: boolean;
      soldCount: number;
      shop: {
        id: string;
        name: string;
        distanceKm: number;
        rating: { average: number | null; count: number };
        isOpen: boolean;
        promoTitle: string | null;
      };
    }
    interface BestShop extends ListItem {
      soldCount: number;
    }
    const best = async (query: Record<string, string | number> = {}) =>
      (
        await http()
          .get('/api/v1/catalog/best-sellers')
          .query({ lat: base.lat, lng: base.lng, radiusKm: 5, limit: 20, ...query })
          .expect(200)
      ).body as { windowDays: number; menu: BestMenu[]; shops: BestShop[] };
    const ourShops = (shops: BestShop[]) =>
      shops.filter((s) => Object.values(shopIds).includes(s.id));
    const ourMenu = (menu: BestMenu[]) =>
      menu.filter((m) => Object.values(shopIds).includes(m.shop.id));

    /** Pesanan langsung di DB (alur checkout → antar sudah diuji di orders.e2e). */
    let seq = 0;
    let courierId: string | undefined;
    /**
     * Constraint `orders_courier_required`: PICKED_UP/DELIVERED wajib punya kurir. Cukup satu user
     * kurir di DB (tidak perlu login/disetujui) untuk pesanan seed.
     */
    const seedCourierId = async (prisma: PrismaService): Promise<string> => {
      courierId ??= (
        await prisma.user.create({
          data: {
            role: 'COURIER',
            status: 'ACTIVE',
            name: 'Kurir Uji Terlaris',
            email: uniqueEmail('kurir-terlaris'),
            passwordHash: 'tidak-dipakai-login',
          },
        })
      ).id;
      return courierId;
    };
    const seedOrder = async (
      status: OrderStatus,
      deliveredAt: Date | null,
      lines: { qty: number; removed?: boolean }[],
    ) => {
      const prisma = ctx.app.get(PrismaService);
      const customer = await prisma.user.findUniqueOrThrow({ where: { email: customerEmail } });
      const needsCourier = status === 'PICKED_UP' || status === 'DELIVERED';
      seq += 1;
      await prisma.order.create({
        data: {
          code: `BST-${Date.now().toString(36)}-${seq}`,
          customerId: customer.id,
          courierId: needsCourier ? await seedCourierId(prisma) : null,
          shopId: shopIds.near,
          status,
          shopName: 'Bakmi Jaya Uji',
          deliveryAddress: 'Jl. Uji No. 1',
          receiverName: 'Pengguna Uji',
          receiverPhone: '081230000000',
          deliveryLat: base.lat,
          deliveryLng: base.lng,
          originalSubtotal: 27500,
          subtotal: 27500,
          deliveryFee: 8000,
          total: 35500,
          distanceMeters: 1000,
          travelMinutes: 5,
          commissionPct: 10,
          courierCutPct: 10,
          merchantEarning: 24750,
          courierEarning: 7200,
          platformEarning: 3550,
          merchantDeadline: new Date(),
          deliveredAt,
          items: {
            create: lines.map((l) => ({
              menuItemId: bakmiItemId,
              name: 'Bakmi ayam pangsit',
              qty: l.qty,
              unitPrice: 27500,
              effectiveUnitPrice: 27500,
              lineTotal: 27500 * l.qty,
              removedAt: l.removed ? new Date() : null,
            })),
          },
        },
      });
    };

    it('validasi query: lat/lng wajib, limit 1–20', async () => {
      await http().get('/api/v1/catalog/best-sellers').expect(400);
      await http()
        .get('/api/v1/catalog/best-sellers')
        .query({ lat: base.lat, lng: base.lng, limit: 21 })
        .expect(400);
    });

    it('data baru: tidak kosong — cadangan soldCount 0 (menu rekomendasi, warung terdekat)', async () => {
      const r = await best();
      expect(r.windowDays).toBe(30);
      const shops = ourShops(r.shops);
      expect(shops.map((s) => s.id).sort()).toEqual([shopIds.near, shopIds.near2].sort());
      expect(shops.every((s) => s.soldCount === 0 && s.isFavorite === false)).toBe(true);
      expect(Object.keys(shops[0]).sort()).toEqual(
        [
          'id',
          'name',
          'categories',
          'distanceKm',
          'rating',
          'bannerUrl',
          'logoUrl',
          'openState',
          'isFavorite',
          'promoTitle',
          'etaMinutes',
          'promos',
          'menuPreview',
          'soldCount',
        ].sort(),
      );

      const menu = ourMenu(r.menu);
      expect(menu.map((m) => m.menuItemId)).toEqual([bakmiItemId]); // menu terhapus tidak ikut
      expect(menu[0]).toMatchObject({
        name: 'Bakmi ayam pangsit',
        price: 27500,
        specialPrice: null,
        specialPromoTitle: null,
        isAvailable: true,
        soldCount: 0,
        shop: { id: shopIds.near, name: 'Bakmi Jaya Uji', isOpen: true, promoTitle: null },
      });
      expect(menu[0].photoUrl).toContain('w_480');
      expect(menu[0].shop.distanceKm).toBeCloseTo(1, 0);
      expect(menu[0].shop.rating).toEqual({ average: null, count: 0 });
    });

    it('"X terjual": hanya DELIVERED dalam 30 hari, baris yang dihapus tidak dihitung', async () => {
      await seedOrder('DELIVERED', new Date(), [{ qty: 3 }, { qty: 5, removed: true }]);
      await seedOrder('DELIVERED', new Date(Date.now() - 40 * 24 * 3600_000), [{ qty: 11 }]);
      await seedOrder('CANCELLED_BY_CUSTOMER', null, [{ qty: 7 }]);

      const r = await best();
      const menu = ourMenu(r.menu);
      expect(menu.find((m) => m.menuItemId === bakmiItemId)?.soldCount).toBe(3);

      const shops = ourShops(r.shops);
      expect(shops.map((s) => s.id)).toEqual([shopIds.near, shopIds.near2]); // terjual dulu
      expect(shops.map((s) => s.soldCount)).toEqual([1, 0]);

      // Di luar radius → tidak tampil
      const away = await best({ lat: base.lat - 0.5, radiusKm: 0.5 });
      expect(ourShops(away.shops)).toEqual([]);
      expect(ourMenu(away.menu)).toEqual([]);
    });
  });

  describe('favorit', () => {
    it('tandai, tampil isFavorite & filter favorites; tanpa login → 401; warung nonaktif → 404', async () => {
      await http()
        .put(`/api/v1/me/favorites/shops/${shopIds.near2}`)
        .set('Authorization', customerToken)
        .expect(204);
      await http()
        .put(`/api/v1/me/favorites/shops/${shopIds.near2}`)
        .set('Authorization', customerToken)
        .expect(204); // idempoten
      await http()
        .put(`/api/v1/me/favorites/shops/${shopIds.inactive}`)
        .set('Authorization', customerToken)
        .expect(404);

      const all = ours((await list({ radiusKm: 5 }, customerToken)).items);
      expect(all.find((i) => i.id === shopIds.near2)?.isFavorite).toBe(true);
      expect(all.find((i) => i.id === shopIds.near)?.isFavorite).toBe(false);

      const fav = ours((await list({ radiusKm: 5, favorites: true }, customerToken)).items);
      expect(fav.map((i) => i.id)).toEqual([shopIds.near2]);

      await http()
        .get('/api/v1/shops')
        .query({ lat: base.lat, lng: base.lng, favorites: true })
        .expect(401);

      const d = await http()
        .get(`/api/v1/shops/${shopIds.near2}`)
        .set('Authorization', customerToken)
        .expect(200);
      expect(d.body.isFavorite).toBe(true);

      await http()
        .delete(`/api/v1/me/favorites/shops/${shopIds.near2}`)
        .set('Authorization', customerToken)
        .expect(204);
      const mine = await http()
        .get('/api/v1/me/favorites/shops')
        .set('Authorization', customerToken)
        .expect(200);
      expect(mine.body).toEqual([]);
    });
  });

  it('kategori warung publik sesuai desain', async () => {
    const r = await http().get('/api/v1/shop-categories').expect(200);
    expect((r.body as { name: string }[]).map((c) => c.name)).toEqual([
      'Makanan berat',
      'Mie & bakso',
      'Kopi & minuman',
      'Jajanan',
      'Ayam & bebek',
      'Sate & bakaran',
      'Roti & kue',
      'Nasi goreng',
      'Seafood',
      'Martabak',
    ]);
  });

  it('admin: kategori warung – slug otomatis, nonaktif tersembunyi, hapus hanya bila tak dipakai', async () => {
    const suffix = Date.now().toString(36);
    const created = await http()
      .post('/api/v1/admin/shop-categories')
      .set('Authorization', admin)
      .send({ name: `Uji & Coba ${suffix}` })
      .expect(201);
    expect(created.body).toMatchObject({ slug: `uji-dan-coba-${suffix}`, isActive: true });
    const id = created.body.id as string;
    const createdSlug = created.body.slug as string;

    const taken = await http()
      .post('/api/v1/admin/shop-categories')
      .set('Authorization', admin)
      .send({ name: `Lain ${suffix}`, slug: createdSlug })
      .expect(409);
    expect(taken.body.code).toBe('CATEGORY_SLUG_TAKEN');

    // Slug diganti manual: format divalidasi, slug kategori lain ditolak, slug baru dipakai filter.
    await http()
      .patch(`/api/v1/admin/shop-categories/${id}`)
      .set('Authorization', admin)
      .send({ slug: 'Bukan Slug' })
      .expect(400);
    const slugTaken = await http()
      .patch(`/api/v1/admin/shop-categories/${id}`)
      .set('Authorization', admin)
      .send({ slug: 'mie-bakso' })
      .expect(409);
    expect(slugTaken.body.code).toBe('CATEGORY_SLUG_TAKEN');
    const renamed = await http()
      .patch(`/api/v1/admin/shop-categories/${id}`)
      .set('Authorization', admin)
      .send({ slug: `uji-${suffix}` })
      .expect(200);
    expect(renamed.body).toMatchObject({ id, slug: `uji-${suffix}`, name: `Uji & Coba ${suffix}` });
    const slug = renamed.body.slug as string;

    // Gambar (ikon filter beranda): SVG boleh, tetapi selalu dikirim sebagai PNG
    const icon = await fakeUpload(
      ctx,
      () =>
        http()
          .post('/api/v1/uploads/signature')
          .set('Authorization', admin)
          .send({ purpose: 'CATEGORY_IMAGE' }),
      { format: 'svg' },
    );
    const withImage = await http()
      .patch(`/api/v1/admin/shop-categories/${id}`)
      .set('Authorization', admin)
      .send({ imagePublicId: icon })
      .expect(200);
    expect(withImage.body.imageUrl).toEqual(expect.stringContaining('f_png'));
    expect(withImage.body.imageUrl).toEqual(expect.stringContaining(icon));
    const shown = await http().get('/api/v1/shop-categories').expect(200);
    expect(
      (shown.body as { slug: string; imageUrl: string | null }[]).find((c) => c.slug === slug),
    ).toMatchObject({ imageUrl: withImage.body.imageUrl as string });

    await http()
      .patch(`/api/v1/admin/shop-categories/${id}`)
      .set('Authorization', admin)
      .send({ isActive: false })
      .expect(200);
    const pub = await http().get('/api/v1/shop-categories').expect(200);
    expect((pub.body as { slug: string }[]).map((c) => c.slug)).not.toContain(slug);
    const rejected = await http()
      .patch('/api/v1/merchant/shop')
      .set('Authorization', near.token)
      .send({ categorySlugs: [slug] })
      .expect(400);
    expect(rejected.body.code).toBe('VALIDATION_ERROR');

    const list = (
      await http().get('/api/v1/admin/shop-categories').set('Authorization', admin).expect(200)
    ).body as { id: string; slug: string; shopCount: number }[];
    const mie = list.find((c) => c.slug === 'mie-bakso')!;
    expect(mie.shopCount).toBeGreaterThan(0);
    const inUse = await http()
      .delete(`/api/v1/admin/shop-categories/${mie.id}`)
      .set('Authorization', admin)
      .expect(409);
    expect(inUse.body.code).toBe('CATEGORY_IN_USE');
    await http()
      .delete(`/api/v1/admin/shop-categories/${id}`)
      .set('Authorization', admin)
      .expect(204);
    // Gambar kategori yang dihapus ikut dilepas
    expect(
      await ctx.app.get(PrismaService).uploadedAsset.count({ where: { publicId: icon } }),
    ).toBe(0);
  });
});
