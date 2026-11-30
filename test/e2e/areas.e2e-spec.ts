import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { wibParts } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { foodDeliveryFee } from '@/modules/pricing/delivery-fee';
import { registerAndVerify } from '../utils/auth-helpers';
import { createTestApp } from '../utils/create-test-app';
import {
  type Ctx,
  type RegisteredPartner,
  SETUP_TIMEOUT_MS,
  activeCourier,
  activeMerchant,
  createAdmin,
} from '../utils/partner-helpers';
import { fundCustomer } from '../utils/wallet-helpers';

/** Kotak [minLng, minLat, maxLng, maxLat] → GeoJSON Polygon (lng, lat). */
const box = (minLng: number, minLat: number, maxLng: number, maxLat: number) => ({
  type: 'Polygon',
  coordinates: [
    [
      [minLng, minLat],
      [maxLng, minLat],
      [maxLng, maxLat],
      [minLng, maxLat],
      [minLng, minLat],
    ],
  ],
});

// Wilayah uji terpencil (Sumba) — jauh dari area seed Bandung & area "E2E Uji" (Flores).
const SUFFIX = randomUUID().slice(0, 6);
const AREA_A = box(119.6, -9.8, 119.7, -9.7);
const INSIDE_A = { lat: -9.75, lng: 119.65 };
const OUTSIDE_ALL = { lat: -9.5, lng: 119.0 };

describe('Area layanan configurable (e2e)', () => {
  let ctx: Ctx;
  let admin: string;
  let merchant: RegisteredPartner;
  let areaA: { id: string; name: string };
  const http = () => request(ctx.app.getHttpServer());
  const prisma = () => ctx.app.get(PrismaService);
  const adminPost = (path: string, body: object) =>
    http().post(`/api/v1/admin/areas${path}`).set('Authorization', admin).send(body);
  const patch = (id: string, body: object) =>
    http().patch(`/api/v1/admin/areas/${id}`).set('Authorization', admin).send(body);
  const check = (p: { lat: number; lng: number }, service?: string) =>
    http()
      .get(`/api/v1/areas/check?lat=${p.lat}&lng=${p.lng}${service ? `&service=${service}` : ''}`)
      .expect(200);

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await createAdmin(ctx);
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    // Area uji dinonaktifkan agar tidak mengganggu run berikutnya.
    await prisma().serviceArea.updateMany({
      where: { name: { endsWith: SUFFIX } },
      data: { active: false },
    });
    await ctx?.app.close();
  });

  describe('admin CRUD & validasi (A11)', () => {
    it('poligon: minimal 3 titik, valid, luas otomatis, tidak tumpang tindih', async () => {
      const few = await adminPost('/preview', {
        polygon: {
          type: 'Polygon',
          coordinates: [
            [
              [119.6, -9.8],
              [119.7, -9.8],
              [119.6, -9.8],
            ],
          ],
        },
      }).expect(400);
      expect(JSON.stringify(few.body.details)).toContain('minimal 3 titik');
      const bowtie = await adminPost('/preview', {
        polygon: {
          type: 'Polygon',
          coordinates: [
            [
              [119.6, -9.8],
              [119.7, -9.7],
              [119.7, -9.8],
              [119.6, -9.7],
              [119.6, -9.8],
            ],
          ],
        },
      }).expect(400);
      expect(JSON.stringify(bowtie.body.details)).toContain('tidak valid');
      // Ring belum ditutup → ditutup otomatis
      const open = await adminPost('/preview', {
        polygon: { type: 'Polygon', coordinates: [AREA_A.coordinates[0].slice(0, 4)] },
      }).expect(200);
      expect(open.body).toMatchObject({ valid: true, points: 4, overlaps: [] });
      expect(open.body.areaKm2).toBeGreaterThan(100);

      await adminPost('', {
        name: `Tanpa layanan ${SUFFIX}`,
        city: 'Sumba',
        polygon: AREA_A,
        active: true,
        services: { food: false, parcel: false },
      }).expect(400);
      await adminPost('', {
        name: `Jam salah ${SUFFIX}`,
        city: 'Sumba',
        polygon: AREA_A,
        hours: [{ days: [1], open: '21:00', close: '08:00' }],
      }).expect(400);

      const a = await adminPost('', {
        name: `Waingapu ${SUFFIX}`,
        city: 'Kab. Sumba Timur',
        polygon: AREA_A,
        active: true,
        services: { food: true, parcel: true },
        fees: { foodBase: 9_000, foodBaseKm: 1, foodPerKm: 2_000, parcelSmall: 20_000 },
      }).expect(201);
      areaA = { id: a.body.id, name: a.body.name };
      expect(a.body).toMatchObject({
        active: true,
        points: 4,
        fees: { foodBase: 9_000, parcelMedium: null },
      });
      expect(a.body.areaKm2).toBeGreaterThan(100);
      expect(a.body.polygon.type).toBe('Polygon');

      // Tumpang tindih dengan area aktif → ditolak; nonaktif boleh, tapi tidak bisa diaktifkan
      const overlapping = box(119.65, -9.75, 119.75, -9.65);
      const rejected = await adminPost('', {
        name: `Lewa ${SUFFIX}`,
        city: 'Sumba',
        polygon: overlapping,
        active: true,
      }).expect(409);
      expect(rejected.body).toMatchObject({
        code: 'AREA_OVERLAP',
        details: { overlaps: [areaA.name] },
      });
      const b = await adminPost('', {
        name: `Lewa ${SUFFIX}`,
        city: 'Sumba',
        polygon: overlapping,
        active: false,
      }).expect(201);
      expect((await patch(b.body.id, { active: true }).expect(409)).body.code).toBe('AREA_OVERLAP');
      // Geser hingga hanya berbagi garis batas → boleh aktif
      await patch(b.body.id, { polygon: box(119.7, -9.8, 119.8, -9.7), active: true }).expect(200);
      await adminPost('', {
        name: `Lewa ${SUFFIX}`,
        city: 'Sumba',
        polygon: box(119.9, -9.8, 120, -9.7),
      }).expect(400); // nama dobel

      const list = await http().get('/api/v1/admin/areas').set('Authorization', admin).expect(200);
      expect(list.body.summary.active).toBeGreaterThanOrEqual(2);
      expect((list.body.items as { id: string }[]).map((i) => i.id)).toEqual(
        expect.arrayContaining([areaA.id, b.body.id]),
      );
      const pub = await http().get('/api/v1/areas').expect(200);
      expect((pub.body as { name: string }[]).map((x) => x.name)).toContain(areaA.name);
      // Publik ikut mengirim batas area (GeoJSON) untuk peta wilayah kerja 10b/K14.
      const pubA = (
        pub.body as { name: string; polygon: { type: string; coordinates: number[][][] } | null }[]
      ).find((x) => x.name === areaA.name);
      expect(pubA?.polygon?.type).toBe('Polygon');
      expect(pubA?.polygon?.coordinates[0]?.length).toBeGreaterThanOrEqual(4);

      // Tanpa pesanan → bisa dihapus
      await http()
        .delete(`/api/v1/admin/areas/${b.body.id}`)
        .set('Authorization', admin)
        .expect(204);
      await http().get(`/api/v1/admin/areas/${b.body.id}`).set('Authorization', admin).expect(404);
      expect(
        await prisma().auditLog.count({
          where: { entityId: b.body.id, action: { startsWith: 'area.' } },
        }),
      ).toBe(3); // buat, ubah (geser + aktifkan), hapus — percobaan yang ditolak tidak mengubah apa pun
      const notAdmin = await registerAndVerify(http, ctx.mail, 'bukanadmin');
      await http()
        .get('/api/v1/admin/areas')
        .set('Authorization', `Bearer ${notAdmin.login.body.accessToken as string}`)
        .expect(403);
    });
  });

  describe('cek titik, jam operasional & checkout (AC)', () => {
    let customer: { token: string; addressId: string };
    let shopId: string;
    let menuItemId: string;

    async function order(addressId = customer.addressId) {
      const body = { shopId, addressId, items: [{ menuItemId, qty: 1 }], promoId: null };
      const q = await http()
        .post('/api/v1/pricing/quote')
        .set('Authorization', customer.token)
        .send(body)
        .expect(200);
      const res = await http()
        .post('/api/v1/orders')
        .set('Authorization', customer.token)
        .set('Idempotency-Key', randomUUID())
        .send({ ...body, expectedTotal: q.body.total });
      return { quote: q.body, res };
    }

    beforeAll(async () => {
      merchant = await activeMerchant(ctx, admin, {
        name: `Warung Waingapu ${SUFFIX}`,
        location: INSIDE_A,
      });
      shopId = (await http().get('/api/v1/merchant/shop').set('Authorization', merchant.token)).body
        .id;
      const cat = await http()
        .post('/api/v1/merchant/menu-categories')
        .set('Authorization', merchant.token)
        .send({ name: 'Menu' });
      menuItemId = (
        await http()
          .post('/api/v1/merchant/menu-items')
          .set('Authorization', merchant.token)
          .send({ categoryId: cat.body.id, name: 'Jagung bose', price: 20_000 })
          .expect(201)
      ).body.id;
      const { login } = await registerAndVerify(http, ctx.mail, 'sumba');
      const token = `Bearer ${login.body.accessToken as string}`;
      const addr = await http()
        .post('/api/v1/me/addresses')
        .set('Authorization', token)
        .send({
          label: 'Rumah',
          address: 'Jl. Uji Waingapu',
          receiverName: 'Rambu',
          receiverPhone: '081234567890',
          location: { lat: -9.74, lng: 119.66 },
        })
        .expect(201);
      await fundCustomer(ctx, admin, token, 200_000);
      customer = { token, addressId: addr.body.id };
    }, SETUP_TIMEOUT_MS);

    it('titik di dalam/luar poligon; area nonaktif (cache dibuang saat area berubah)', async () => {
      expect((await check(INSIDE_A, 'food')).body).toMatchObject({
        available: true,
        area: { id: areaA.id },
        open: true,
        hoursToday: null,
      });
      expect((await check(OUTSIDE_ALL)).body).toMatchObject({
        available: false,
        reason: 'OUTSIDE',
      });
      await patch(areaA.id, { active: false }).expect(200);
      expect((await check(INSIDE_A)).body).toMatchObject({
        available: false,
        reason: 'INACTIVE',
        area: { id: areaA.id },
      });
      await patch(areaA.id, { active: true }).expect(200);
      expect((await check(INSIDE_A)).body.available).toBe(true);
    });

    it('tarif area dipakai di checkout; areaId tersimpan; tujuan di luar area ditolak', async () => {
      const { quote, res } = await order();
      expect(res.status).toBe(201);
      expect(quote.area).toMatchObject({ ok: true, id: areaA.id, customFees: true });
      expect(quote.delivery.fee).toBe(
        foodDeliveryFee(quote.delivery.distanceMeters, { baseFee: 9_000, baseKm: 1, perKm: 2_000 }),
      );
      expect(quote.delivery.fee).toBeGreaterThanOrEqual(9_000);
      expect((await prisma().order.findUniqueOrThrow({ where: { id: res.body.id } })).areaId).toBe(
        areaA.id,
      );

      // Kirim barang dari area ini → tarif kecil khusus area (Rp20.000)
      const pq = await http()
        .post('/api/v1/parcels/quote')
        .set('Authorization', customer.token)
        .send({
          pickup: { addressId: customer.addressId },
          drop: { address: 'Jl. Tujuan Waingapu', location: { lat: -9.72, lng: 119.68 } },
          size: 'SMALL',
          weightKg: 1,
        })
        .expect(200);
      expect(pq.body).toMatchObject({
        baseFee: 20_000,
        total: 20_000,
        area: { ok: true, customFees: true },
      });

      const far = await http()
        .post('/api/v1/me/addresses')
        .set('Authorization', customer.token)
        .send({
          label: 'Jauh',
          address: 'Jl. Di luar area',
          receiverName: 'Rambu',
          receiverPhone: '081234567890',
          location: { lat: -9.69, lng: 119.66 },
        })
        .expect(201);
      // Titik tujuan di luar semua area (utara area A, masih dekat warung)
      const out = await order(far.body.id);
      expect(out.quote.area).toMatchObject({ ok: false, point: 'DROP', reason: 'OUTSIDE' });
      expect(out.res.status).toBe(409);
      expect(out.res.body).toMatchObject({ code: 'AREA_UNAVAILABLE', details: { point: 'DROP' } });
    });

    it('di luar jam operasional → AREA_CLOSED; area nonaktif → AREA_INACTIVE; pesanan berjalan tetap jalan', async () => {
      const running = await order();
      expect(running.res.status).toBe(201);

      const today = wibParts(new Date()).isoDay;
      const otherDays = [1, 2, 3, 4, 5, 6, 7].filter((d) => d !== today);
      await patch(areaA.id, { hours: [{ days: otherDays, open: '08:00', close: '21:00' }] }).expect(
        200,
      );
      const closedCheck = await check(INSIDE_A, 'food');
      expect(closedCheck.body).toMatchObject({ available: false, reason: 'CLOSED', open: false });
      expect(new Date(closedCheck.body.nextOpenAt).getTime()).toBeGreaterThan(Date.now());
      const closed = await order();
      expect(closed.res.status).toBe(409);
      expect(closed.res.body).toMatchObject({ code: 'AREA_CLOSED', details: { point: 'PICKUP' } });
      await patch(areaA.id, { hours: [] }).expect(200);

      await patch(areaA.id, { active: false }).expect(200);
      const inactive = await order();
      expect(inactive.res.status).toBe(409);
      expect(inactive.res.body.code).toBe('AREA_INACTIVE');
      // Pesanan yang sudah berjalan tetap bisa diproses warung
      await http()
        .post(`/api/v1/merchant/orders/${running.res.body.id}/accept`)
        .set('Authorization', merchant.token)
        .send({ prepMinutes: 10 })
        .expect(200);
      await patch(areaA.id, { active: true }).expect(200);
    });

    it('kurir di wilayah itu diberi tahu saat area dinonaktifkan; area terpakai tidak bisa dihapus', async () => {
      const courier = await activeCourier(ctx, admin);
      await http()
        .put('/api/v1/courier/work-areas')
        .set('Authorization', courier.token)
        .send({ primaryAreaId: areaA.id, additionalAreaIds: [] })
        .expect(200);
      await patch(areaA.id, { active: false }).expect(200);
      const n = await http()
        .get('/api/v1/notifications')
        .set('Authorization', courier.token)
        .expect(200);
      expect((n.body.items as { type: string }[]).map((x) => x.type)).toContain('area.deactivated');

      const del = await http()
        .delete(`/api/v1/admin/areas/${areaA.id}`)
        .set('Authorization', admin)
        .expect(409);
      expect(del.body).toMatchObject({ code: 'AREA_IN_USE', details: { couriers: 1 } });
      expect(del.body.details.orders).toBeGreaterThanOrEqual(1);
    });
  });
});
