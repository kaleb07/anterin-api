import request from 'supertest';
import { ShopsService } from '@/modules/shops/shops.service';
import { AppException } from '@/common/exceptions/app.exception';
import { registerAndVerify } from '../utils/auth-helpers';
import { createTestApp } from '../utils/create-test-app';
import {
  type Ctx,
  type RegisteredPartner,
  activeMerchant,
  createAdmin,
  fakeUpload,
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
    customerToken = `Bearer ${(await registerAndVerify(http, ctx.mail, 'katalog')).login.body.accessToken as string}`;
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

  describe('menu merchant (M04/M05) & detail warung (03)', () => {
    let itemId: string;
    let soldOutId: string;

    it('kategori & menu: harga integer, foto CDN, habis, rekomendasi', async () => {
      const t = near.token;
      const mie = await http()
        .post('/api/v1/merchant/menu-categories')
        .set('Authorization', t)
        .send({ name: 'Mie & bakso' })
        .expect(201);
      const minum = await http()
        .post('/api/v1/merchant/menu-categories')
        .set('Authorization', t)
        .send({ name: 'Minuman', sortOrder: 2 })
        .expect(201);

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
          categoryId: mie.body.id,
          name: 'Bakmi ayam pangsit',
          price: 27500,
          isRecommended: true,
          photoPublicId: photo,
        })
        .expect(201);
      itemId = item.body.id as string;
      expect(item.body.photoUrl).toContain('f_auto,q_auto,c_limit,w_480');

      const bad = await http()
        .post('/api/v1/merchant/menu-items')
        .set('Authorization', t)
        .send({ categoryId: mie.body.id, name: 'Murah', price: 1.5 })
        .expect(400);
      expect(bad.body.code).toBe('VALIDATION_ERROR');

      const tea = await http()
        .post('/api/v1/merchant/menu-items')
        .set('Authorization', t)
        .send({ categoryId: minum.body.id, name: 'Es teh manis', price: 6000 })
        .expect(201);
      soldOutId = tea.body.id as string;
      await http()
        .patch(`/api/v1/merchant/menu-items/${soldOutId}/availability`)
        .set('Authorization', t)
        .send({ isAvailable: false })
        .expect(200);

      // Kategori berisi menu tidak bisa dihapus
      await http()
        .delete(`/api/v1/merchant/menu-categories/${mie.body.id}`)
        .set('Authorization', t)
        .expect(409);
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
});
