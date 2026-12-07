import request from 'supertest';
import { toWibDate } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { foodDeliveryFee } from '@/modules/pricing/delivery-fee';
import { SettingsService } from '@/modules/settings/settings.service';
import { registerAndVerify } from '../utils/auth-helpers';
import { createTestApp } from '../utils/create-test-app';
import {
  activeMerchant,
  createAdmin,
  type Ctx,
  menuCategoryId,
  offsetKm,
  randomBase,
  type RegisteredPartner,
  SETUP_TIMEOUT_MS,
} from '../utils/partner-helpers';

const DAY = 24 * 3600_000;
const today = () => toWibDate(new Date());
const inDays = (n: number) => toWibDate(new Date(Date.now() + n * DAY));
const ALL_WEEK = [1, 2, 3, 4, 5, 6, 7];

interface Quote {
  lines: { menuItemId: string; effectiveUnitPrice: number; specialPromoId: string | null }[];
  subtotal: number;
  originalSubtotal: number;
  promos: {
    promoId: string;
    eligible: boolean;
    reason: string | null;
    message: string | null;
    shortfall: number;
  }[];
  appliedPromoId: string | null;
  appliedDeliveryPromoId: string | null;
  rejectedPromo: { promoId: string; reason: string } | null;
  itemDiscount: number;
  delivery: { distanceMeters: number; fee: number; discount: number; estimated: boolean };
  total: number;
  orderable: { ok: boolean };
}

describe('Promo & harga (e2e)', () => {
  let ctx: Ctx;
  let admin: string;
  let merchant: RegisteredPartner;
  let other: RegisteredPartner;
  let shopId: string;
  let menu: Record<'bakmi' | 'esteh' | 'pangsit', string>;
  let customer: string;
  let addressId: string;
  const http = () => request(ctx.app.getHttpServer());

  const createPromo = (token: string, body: object) =>
    http().post('/api/v1/merchant/promos').set('Authorization', token).send(body);

  const quote = async (body: object = {}): Promise<Quote> => {
    const r = await http()
      .post('/api/v1/pricing/quote')
      .set('Authorization', customer)
      .send({
        shopId,
        addressId,
        items: [
          { menuItemId: menu.bakmi, qty: 2 },
          { menuItemId: menu.esteh, qty: 1 },
        ],
        ...body,
      })
      .expect(200);
    return r.body as Quote;
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await createAdmin(ctx);
    const base = randomBase();
    merchant = await activeMerchant(ctx, admin, { name: 'Bakmi Jaya Promo', location: base });
    other = await activeMerchant(ctx, admin, { location: offsetKm(base, 3) });
    shopId = (await http().get('/api/v1/merchant/shop').set('Authorization', merchant.token)).body
      .id as string;

    const categoryId = await menuCategoryId(ctx, merchant.token);
    const item = async (name: string, price: number) =>
      (
        await http()
          .post('/api/v1/merchant/menu-items')
          .set('Authorization', merchant.token)
          .send({ categoryId: categoryId, name, price })
          .expect(201)
      ).body.id as string;
    menu = {
      bakmi: await item('Bakmi ayam pangsit', 22_000),
      esteh: await item('Es teh manis', 6_000),
      pangsit: await item('Pangsit goreng', 18_000),
    };

    const c = await registerAndVerify(http, ctx.mail, 'promo');
    customer = `Bearer ${c.login.body.accessToken as string}`;
    const addr = await http()
      .post('/api/v1/me/addresses')
      .set('Authorization', customer)
      .send({
        label: 'Rumah',
        address: 'Jl. Melati No. 12',
        receiverName: 'Sinta',
        receiverPhone: '081234567890',
        location: offsetKm(base, 1),
      })
      .expect(201);
    addressId = addr.body.id as string;
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    await ctx?.app.close();
  });

  describe('M06 – validasi promo warung', () => {
    const base = () => ({
      title: 'Promo makan siang',
      minSubtotal: 0,
      startDate: today(),
      endDate: inDays(10),
      daysOfWeek: ALL_WEEK,
    });

    it.each([
      ['persen tanpa besar diskon', { type: 'PCT' }, 'percent'],
      ['potongan tanpa nominal', { type: 'NOMINAL' }, 'amount'],
      ['menu pilihan kosong', { type: 'PCT', percent: 10, scope: 'SELECTED' }, 'items'],
      [
        'tanggal berakhir < mulai',
        { type: 'PCT', percent: 10, startDate: inDays(5), endDate: inDays(1) },
        'endDate',
      ],
      ['jam mulai tanpa jam selesai', { type: 'PCT', percent: 10, startTime: '14:00' }, 'endTime'],
      [
        'jam selesai ≤ mulai',
        { type: 'PCT', percent: 10, startTime: '17:00', endTime: '14:00' },
        'endTime',
      ],
    ])('%s → 400 PROMO_INVALID', async (_n, over, field) => {
      const r = await createPromo(merchant.token, { ...base(), ...over }).expect(400);
      expect(r.body.code).toBe('PROMO_INVALID');
      expect(r.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ field })]));
    });

    it('harga spesial harus < harga normal; menu warung lain ditolak', async () => {
      const tooHigh = await createPromo(merchant.token, {
        ...base(),
        type: 'ITEM_PRICE',
        items: [{ menuItemId: menu.bakmi, specialPrice: 22_000 }],
      }).expect(400);
      expect(JSON.stringify(tooHigh.body.details)).toContain('lebih murah');

      const foreign = await createPromo(other.token, {
        ...base(),
        type: 'ITEM_PRICE',
        items: [{ menuItemId: menu.bakmi, specialPrice: 1_000 }],
      }).expect(400);
      expect(JSON.stringify(foreign.body.details)).toContain('tidak ditemukan');
    });

    it('merchant tidak bisa membuat potongan ongkir; jenis tidak bisa diubah', async () => {
      await createPromo(merchant.token, { ...base(), type: 'DELIVERY_FEE', amount: 3_000 }).expect(
        400,
      );
      const draft = await createPromo(merchant.token, {
        ...base(),
        type: 'PCT',
        percent: 10,
      }).expect(201);
      expect(draft.body).toMatchObject({ status: 'DRAFT', isLiveNow: false });
      await http()
        .put(`/api/v1/merchant/promos/${draft.body.id}`)
        .set('Authorization', merchant.token)
        .send({ ...base(), type: 'NOMINAL', amount: 5_000 })
        .expect(400);
      // Draf belum bisa di-toggle; terbitkan dulu
      await http()
        .patch(`/api/v1/merchant/promos/${draft.body.id}/active`)
        .set('Authorization', merchant.token)
        .send({ active: true })
        .expect(409);
      await http()
        .delete(`/api/v1/merchant/promos/${draft.body.id}`)
        .set('Authorization', merchant.token)
        .expect(204);
    });

    it('anti-IDOR: promo warung lain → 404', async () => {
      const p = await createPromo(merchant.token, { ...base(), type: 'PCT', percent: 5 }).expect(
        201,
      );
      await http()
        .get(`/api/v1/merchant/promos/${p.body.id}`)
        .set('Authorization', other.token)
        .expect(404);
      await http()
        .post(`/api/v1/merchant/promos/${p.body.id}/publish`)
        .set('Authorization', other.token)
        .expect(404);
      await http()
        .delete(`/api/v1/merchant/promos/${p.body.id}`)
        .set('Authorization', merchant.token)
        .expect(204);
    });
  });

  describe('harga spesial, promo keranjang & potongan ongkir', () => {
    let special: string;
    let pct: string;
    let ongkir: string;

    it('harga spesial tampil di katalog (03) & label promo di daftar (02)', async () => {
      const sp = await createPromo(merchant.token, {
        title: 'Harga spesial makan siang',
        type: 'ITEM_PRICE',
        minSubtotal: 0,
        startDate: today(),
        endDate: inDays(10),
        daysOfWeek: ALL_WEEK,
        items: [{ menuItemId: menu.bakmi, specialPrice: 18_000 }],
        quotaTotal: 300,
        publish: true,
      }).expect(201);
      special = sp.body.id as string;
      expect(sp.body).toMatchObject({
        status: 'ACTIVE',
        isLiveNow: true,
        usedCount: 0,
        quotaTotal: 300,
      });

      const p = await createPromo(merchant.token, {
        title: 'Diskon 10%',
        type: 'PCT',
        percent: 10,
        maxDiscount: 10_000,
        minSubtotal: 40_000,
        startDate: today(),
        endDate: inDays(10),
        daysOfWeek: ALL_WEEK,
        publish: true,
      }).expect(201);
      pct = p.body.id as string;

      const d = await http().get(`/api/v1/shops/${shopId}`).expect(200);
      const bakmi = (
        d.body.menu as {
          items: { id: string; specialPrice: number | null; specialPromoTitle: string | null }[];
        }[]
      )
        .flatMap((c) => c.items)
        .find((i) => i.id === menu.bakmi);
      expect(bakmi).toMatchObject({
        specialPrice: 18_000,
        specialPromoTitle: 'Harga spesial makan siang',
      });
      expect((d.body.promos as { id: string }[]).map((x) => x.id)).toEqual([pct]);

      const shopLoc = d.body.location as { lat: number; lng: number };
      const list = await http()
        .get('/api/v1/shops')
        .query({ ...shopLoc, radiusKm: 1 })
        .expect(200);
      const card = (list.body.items as { id: string; promoTitle: string | null }[]).find(
        (s) => s.id === shopId,
      );
      expect(card?.promoTitle).toBeTruthy();
    });

    it('AC: item berharga spesial tidak ikut promo keranjang → min belanja kurang', async () => {
      const q = await quote();
      expect(q.lines.find((l) => l.menuItemId === menu.bakmi)).toMatchObject({
        effectiveUnitPrice: 18_000,
        specialPromoId: special,
      });
      expect(q).toMatchObject({ originalSubtotal: 50_000, subtotal: 42_000 });
      // Dasar promo hanya es teh (6.000) → kurang 34.000 dari minimum 40.000
      expect(q.promos.find((p) => p.promoId === pct)).toMatchObject({
        eligible: false,
        reason: 'MIN_SUBTOTAL',
        shortfall: 34_000,
        message: 'Belanja Rp34.000 lagi untuk memakai promo ini.',
      });
      expect(q.appliedPromoId).toBeNull();
      expect(q.appliedDeliveryPromoId).toBeNull();
      // Ongkir dari jarak (tanpa Google key di test → estimasi)
      expect(q.delivery.estimated).toBe(true);
      expect(q.delivery.fee).toBe(
        foodDeliveryFee(q.delivery.distanceMeters, { baseFee: 5_000, baseKm: 1, perKm: 1_000 }),
      );
      expect(q.total).toBe(42_000 + q.delivery.fee);
      expect(q.orderable.ok).toBe(true);

      const chosen = await quote({ promoId: pct });
      expect(chosen.rejectedPromo).toMatchObject({ promoId: pct, reason: 'MIN_SUBTOTAL' });
    });

    it('potongan ongkir dari admin (promo platform) dipakai otomatis; audit log', async () => {
      const r = await http()
        .post('/api/v1/admin/promos')
        .set('Authorization', admin)
        .send({
          title: 'Potongan ongkir Rp3.000',
          amount: 3_000,
          minSubtotal: 0,
          startDate: today(),
          endDate: inDays(10),
          daysOfWeek: ALL_WEEK,
          publish: true,
        })
        .expect(201);
      ongkir = r.body.id as string;
      expect(r.body).toMatchObject({ type: 'DELIVERY_FEE', status: 'ACTIVE' });
      await http().get('/api/v1/admin/promos').set('Authorization', merchant.token).expect(403);

      const q = await quote();
      expect(q.appliedPromoId).toBeNull();
      expect(q.appliedDeliveryPromoId).toBe(ongkir);
      expect(q.delivery.discount).toBe(Math.min(3_000, q.delivery.fee));
      expect(q.total).toBe(42_000 + q.delivery.fee - q.delivery.discount);

      const audit = await ctx.app
        .get(PrismaService)
        .auditLog.findMany({ where: { entityId: ongkir } });
      expect(audit.map((a) => a.action)).toEqual(['promo.create']);
    });

    it('harga spesial dimatikan → promo 10% dan potongan ongkir dipakai otomatis', async () => {
      await http()
        .patch(`/api/v1/merchant/promos/${special}/active`)
        .set('Authorization', merchant.token)
        .send({ active: false })
        .expect(200);
      const q = await quote();
      expect(q.subtotal).toBe(50_000);
      expect(q.appliedPromoId).toBe(pct);
      expect(q.appliedDeliveryPromoId).toBe(ongkir);
      expect(q.itemDiscount).toBe(5_000);
      expect(q.delivery.discount).toBe(Math.min(3_000, q.delivery.fee));
      expect(q.total).toBe(50_000 - 5_000 + q.delivery.fee - q.delivery.discount);

      const ongkirOnly = await quote({ promoId: null, deliveryPromoId: ongkir });
      expect(ongkirOnly).toMatchObject({ appliedPromoId: null, appliedDeliveryPromoId: ongkir });

      // Klien lama masih bisa memilih voucher ongkir lewat promoId.
      const legacy = await quote({ promoId: ongkir });
      expect(legacy).toMatchObject({ appliedPromoId: null, appliedDeliveryPromoId: ongkir });

      const noPromo = await quote({ promoId: null, deliveryPromoId: null });
      expect(noPromo).toMatchObject({
        appliedPromoId: null,
        appliedDeliveryPromoId: null,
        itemDiscount: 0,
        delivery: { discount: 0 },
        total: 50_000 + noPromo.delivery.fee,
      });
    });

    it('AC: kuota habis & batas per pelanggan', async () => {
      const prisma = ctx.app.get(PrismaService);
      await prisma.promo.update({ where: { id: pct }, data: { quotaTotal: 5, usedCount: 5 } });
      expect((await quote()).promos.find((p) => p.promoId === pct)).toMatchObject({
        eligible: false,
        reason: 'QUOTA_EXHAUSTED',
      });

      await prisma.promo.update({
        where: { id: pct },
        data: { quotaTotal: null, usedCount: 1, customerLimit: 'ONCE_PER_PROMO' },
      });
      const userId = (await http().get('/api/v1/me').set('Authorization', customer)).body
        .id as string;
      await prisma.promoRedemption.create({ data: { promoId: pct, userId, discount: 5_000 } });
      expect((await quote()).promos.find((p) => p.promoId === pct)).toMatchObject({
        eligible: false,
        reason: 'CUSTOMER_LIMIT',
      });

      // Promo yang sudah dipakai tidak bisa dihapus
      const del = await http()
        .delete(`/api/v1/merchant/promos/${pct}`)
        .set('Authorization', merchant.token)
        .expect(409);
      expect(del.body.code).toBe('PROMO_IN_USE');
    });

    it('tarif ongkir dari Pengaturan', async () => {
      const settings = ctx.app.get(SettingsService);
      const before = await quote();
      await settings.set(
        'pricing.food',
        { baseFee: 8_000, baseKm: 1, perKm: 2_000, maxDistanceKm: 8 },
        'test',
      );
      try {
        const after = await quote();
        expect(after.delivery.fee).toBe(
          foodDeliveryFee(after.delivery.distanceMeters, {
            baseFee: 8_000,
            baseKm: 1,
            perKm: 2_000,
          }),
        );
        expect(after.delivery.fee).toBeGreaterThan(before.delivery.fee);
      } finally {
        await settings.set(
          'pricing.food',
          { baseFee: 5_000, baseKm: 1, perKm: 1_000, maxDistanceKm: 8 },
          'test',
        );
      }
    });
  });

  describe('keamanan quote', () => {
    it('alamat milik orang lain → 404; menu warung lain → 400; peran lain → 403', async () => {
      const someone = await registerAndVerify(http, ctx.mail, 'promo2');
      const theirToken = `Bearer ${someone.login.body.accessToken as string}`;
      await http()
        .post('/api/v1/pricing/quote')
        .set('Authorization', theirToken)
        .send({ shopId, addressId, items: [{ menuItemId: menu.esteh, qty: 1 }] })
        .expect(404);

      const otherCategoryId = await menuCategoryId(ctx, other.token);
      const foreignItem = await http()
        .post('/api/v1/merchant/menu-items')
        .set('Authorization', other.token)
        .send({ categoryId: otherCategoryId, name: 'Menu lain', price: 10_000 })
        .expect(201);
      await http()
        .post('/api/v1/pricing/quote')
        .set('Authorization', customer)
        .send({ shopId, addressId, items: [{ menuItemId: foreignItem.body.id, qty: 1 }] })
        .expect(400);

      await http()
        .post('/api/v1/pricing/quote')
        .set('Authorization', merchant.token)
        .send({ shopId, addressId, items: [{ menuItemId: menu.esteh, qty: 1 }] })
        .expect(403);
      await http()
        .post('/api/v1/pricing/quote')
        .set('Authorization', customer)
        .send({ shopId, items: [{ menuItemId: menu.esteh, qty: 1 }] })
        .expect(400);
    });
  });
});
