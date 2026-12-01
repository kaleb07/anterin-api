import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { ParcelsService } from '@/modules/parcels/parcels.service';
import { registerAndVerify } from '../utils/auth-helpers';
import { createTestApp } from '../utils/create-test-app';
import {
  type Ctx,
  type RegisteredPartner,
  SETUP_TIMEOUT_MS,
  activeCourier,
  activeMerchant,
  createAdmin,
  fakeUpload,
  offsetKm,
  randomBase,
} from '../utils/partner-helpers';
import { balances, fundCustomer } from '../utils/wallet-helpers';

interface Parcel {
  id: string;
  code: string;
  status: string;
  statusLabel: string;
  pin: string | null;
  trackingUrl: string;
  total: number;
  canCancel: boolean;
  pinLocked: boolean;
  actions: string[];
  timeline: { step: string; at: string | null }[];
  pickupProofUrl: string | null;
  courier: { name: string; plate: string } | null;
}

describe('Kirim barang (e2e)', () => {
  let ctx: Ctx;
  let admin: string;
  let courier: RegisteredPartner;
  let otherCourier: RegisteredPartner;
  let merchant: RegisteredPartner;
  let base: { lat: number; lng: number };
  const http = () => request(ctx.app.getHttpServer());
  const prisma = () => ctx.app.get(PrismaService);
  const parcels = () => ctx.app.get(ParcelsService);

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await createAdmin(ctx);
    base = randomBase();
    courier = await activeCourier(ctx, admin);
    otherCourier = await activeCourier(ctx, admin, { name: 'Budi Santoso' });
    merchant = await activeMerchant(ctx, admin, { location: offsetKm(base, 3) });
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    await ctx?.app.close();
  });

  async function sender(fund = 100_000) {
    const { login } = await registerAndVerify(http, ctx.mail, 'kirim');
    const token = `Bearer ${login.body.accessToken as string}`;
    const addr = await http()
      .post('/api/v1/me/addresses')
      .set('Authorization', token)
      .send({
        label: 'Kampus',
        address: 'Jl. Ganesha No. 10, Coblong',
        note: 'Paket di pos satpam',
        receiverName: 'Sinta Rahma',
        receiverPhone: '081200001120',
        location: base,
      })
      .expect(201);
    const funded = fund ? await fundCustomer(ctx, admin, token, fund) : 0;
    return { token, id: login.body.user.id as string, addressId: addr.body.id as string, funded };
  }

  const shipment = (addressId: string) => ({
    pickup: { addressId },
    drop: { address: 'Jl. Melati No. 12, Sukajadi', location: offsetKm(base, 6) },
    size: 'MEDIUM',
    weightKg: 2,
  });

  const details = {
    receiverName: 'Raka Aditya',
    receiverPhone: '0857 1234 4410',
    courierNote: 'Rumah cat hijau',
    goodsType: 'CLOTHING',
    prohibitedItemsConsent: true,
  };

  function create(token: string, body: object, key = randomUUID()) {
    return http()
      .post('/api/v1/parcels')
      .set('Authorization', token)
      .set('Idempotency-Key', key)
      .send(body);
  }

  async function send(s: { token: string; addressId: string }): Promise<Parcel> {
    const r = await create(s.token, {
      ...shipment(s.addressId),
      ...details,
      expectedTotal: 18_000,
    }).expect(201);
    return r.body as Parcel;
  }

  const courierAct = (id: string, action: string, body: object = {}, token = courier.token) =>
    http().post(`/api/v1/courier/parcels/${id}/${action}`).set('Authorization', token).send(body);

  async function toInTransit(p: Parcel) {
    await parcels().assignCourier(p.id, courier.userId);
    const proofPublicId = await fakeUpload(ctx, () =>
      http()
        .post('/api/v1/uploads/signature')
        .set('Authorization', courier.token)
        .send({ purpose: 'PICKUP_PROOF' }),
    );
    await courierAct(p.id, 'pickup', { proofPublicId }).expect(200);
    await courierAct(p.id, 'start-delivery').expect(200);
  }

  describe('ongkir (05)', () => {
    it('pilihan ukuran & quote: tarif dasar + Rp1.000/kg di atas 3 kg, batas berat per ukuran', async () => {
      const s = await sender(0);
      const opts = await http()
        .get('/api/v1/parcels/options')
        .set('Authorization', s.token)
        .expect(200);
      expect(opts.body.sizes).toEqual([
        expect.objectContaining({ size: 'SMALL', label: 'Kecil', maxKg: 5, baseFee: 14_000 }),
        expect.objectContaining({
          size: 'MEDIUM',
          dimensions: '40×30×20 cm',
          maxKg: 10,
          baseFee: 18_000,
        }),
        expect.objectContaining({ size: 'LARGE', maxKg: 20, baseFee: 25_000 }),
      ]);

      const quote = (body: object) =>
        http().post('/api/v1/parcels/quote').set('Authorization', s.token).send(body);
      const q2 = await quote(shipment(s.addressId)).expect(200);
      expect(q2.body).toMatchObject({ baseFee: 18_000, weightFee: 0, total: 18_000 });
      expect(q2.body.distanceKm).toBeGreaterThan(5);
      const q5 = await quote({ ...shipment(s.addressId), weightKg: 5 }).expect(200);
      expect(q5.body).toMatchObject({ weightFee: 2_000, total: 20_000 });
      const heavy = await quote({ ...shipment(s.addressId), size: 'SMALL', weightKg: 6 }).expect(
        400,
      );
      expect(heavy.body.details).toEqual([expect.objectContaining({ field: 'weightKg' })]);
      await quote({ ...shipment(s.addressId), drop: { address: 'Jl. Tanpa Titik No. 1' } }).expect(
        400,
      );
    });
  });

  describe('buat kiriman (05e)', () => {
    it('validasi: persetujuan isi paket, "Lainnya", ongkir berubah, Idempotency-Key, saldo kurang', async () => {
      const s = await sender();
      const body = { ...shipment(s.addressId), ...details, expectedTotal: 18_000 };
      await create(s.token, { ...body, prohibitedItemsConsent: false }).expect(400);
      await create(s.token, { ...body, goodsType: 'OTHER' }).expect(400);
      const changed = await create(s.token, { ...body, expectedTotal: 15_000 }).expect(409);
      expect(changed.body).toMatchObject({
        code: 'ORDER_PRICE_CHANGED',
        details: { total: 18_000 },
      });
      await http().post('/api/v1/parcels').set('Authorization', s.token).send(body).expect(400);
      const poor = await sender(0);
      const short = await create(poor.token, {
        ...body,
        pickup: { addressId: poor.addressId },
      }).expect(409);
      expect(short.body.code).toBe('INSUFFICIENT_BALANCE');
      await create(merchant.token, body).expect(403);
    });
  });

  describe('alur penuh', () => {
    it('cari kurir → jemput (foto) → antar → PIN cocok → selesai; ongkir ke kurir lewat ledger', async () => {
      const s = await sender();
      const p = await send(s);
      expect(p).toMatchObject({
        code: expect.stringMatching(/^ANT-\d+$/),
        status: 'SEARCHING_COURIER',
        statusLabel: 'Mencari kurir',
        pin: expect.stringMatching(/^\d{4}$/),
        total: 18_000,
        canCancel: true,
        courier: null,
      });
      expect(p.trackingUrl).toMatch(/\/lacak\/c[a-z0-9]{24}\.[0-9a-f]{40}$/);
      expect(await balances(ctx, s.token)).toEqual({ available: s.funded - 18_000, held: 18_000 });

      // Halaman lacak publik untuk penerima (tanpa login)
      const token = p.trackingUrl.split('/lacak/')[1];
      const pub = await http().get(`/api/v1/track/${token}`).expect(200);
      expect(pub.body).toMatchObject({
        code: p.code,
        pin: p.pin,
        receiverName: 'Raka A.',
        senderName: 'Sinta R.',
        courier: null,
        dropLocation: offsetKm(base, 6),
        // Belum dijemput → posisi kurir & rute tidak dibagikan ke penerima.
        courierLocation: null,
        route: null,
        etaMinutes: null,
      });
      // Privasi: tanpa titik jemput & nomor HP.
      expect(Object.keys(pub.body).filter((k) => /pickup|phone/i.test(k))).toEqual([]);
      await http()
        .get(`/api/v1/track/${token.slice(0, -1)}${token.endsWith('0') ? '1' : '0'}`)
        .expect(404);
      await http().get('/api/v1/track/bukan-token').expect(404);

      await parcels().assignCourier(p.id, courier.userId);
      await expect(parcels().assignCourier(p.id, otherCourier.userId)).rejects.toThrow();

      // Kurir: tanpa PIN, nama singkat, pendapatan
      const job = await http()
        .get(`/api/v1/courier/parcels/${p.id}`)
        .set('Authorization', courier.token)
        .expect(200);
      expect(job.body).not.toHaveProperty('pin');
      expect(job.body).toMatchObject({
        status: 'ASSIGNED',
        statusLabel: 'Ke titik jemput',
        courierEarning: 16_200,
        courierNote: 'Paket di pos satpam · Rumah cat hijau',
        pickup: { name: 'Sinta R.' },
        drop: { name: 'Raka A.', phone: '+6285712344410' },
        actions: ['PICK_UP'],
      });
      await http()
        .get(`/api/v1/courier/parcels/${p.id}`)
        .set('Authorization', otherCourier.token)
        .expect(404);

      await courierAct(p.id, 'arrived').expect(204);
      await courierAct(p.id, 'pickup', {}).expect(400); // foto wajib
      const proofPublicId = await fakeUpload(ctx, () =>
        http()
          .post('/api/v1/uploads/signature')
          .set('Authorization', courier.token)
          .send({ purpose: 'PICKUP_PROOF' }),
      );
      await courierAct(p.id, 'deliver', { pin: p.pin }).expect(409); // belum dijemput
      expect((await courierAct(p.id, 'pickup', { proofPublicId }).expect(200)).body.status).toBe(
        'PICKED_UP',
      );

      const noCancel = await http()
        .post(`/api/v1/parcels/${p.id}/cancel`)
        .set('Authorization', s.token)
        .send({ reason: 'NOT_READY' })
        .expect(409);
      expect(noCancel.body.code).toBe('PARCEL_NOT_CANCELLABLE');

      await courierAct(p.id, 'start-delivery').expect(200);
      const wrong = await courierAct(p.id, 'deliver', {
        pin: p.pin === '0000' ? '1111' : '0000',
      }).expect(400);
      expect(wrong.body).toMatchObject({
        code: 'PARCEL_PIN_INVALID',
        details: { remainingAttempts: 4 },
      });
      await courierAct(p.id, 'deliver', { pin: '12a4' }).expect(400);
      const done = await courierAct(p.id, 'deliver', { pin: p.pin }).expect(200);
      expect(done.body).toMatchObject({ status: 'DELIVERED' });

      const after = (
        await http().get(`/api/v1/parcels/${p.id}`).set('Authorization', s.token).expect(200)
      ).body as Parcel;
      expect(after.pin).toBeNull();
      expect(after.pickupProofUrl).toEqual(expect.any(String));
      expect(after.courier).toMatchObject({ name: 'Andi P.' });
      expect(after.timeline.map((t) => t.step)).toEqual([
        'CREATED',
        'ASSIGNED',
        'PICKED_UP',
        'IN_TRANSIT',
        'DELIVERED',
      ]);
      expect((await http().get(`/api/v1/track/${token}`).expect(200)).body.pin).toBeNull();

      expect(await balances(ctx, s.token)).toEqual({ available: s.funded - 18_000, held: 0 });
      const settle = await prisma().journalEntry.findFirstOrThrow({
        where: { referenceId: p.id, type: 'PARCEL_SETTLED' },
        include: { lines: { include: { account: true } } },
      });
      expect(settle.lines.find((l) => l.account.userId === courier.userId)?.credit).toBe(16_200);
      const hist = await http()
        .get('/api/v1/wallet/history?direction=OUT')
        .set('Authorization', s.token)
        .expect(200);
      expect(hist.body.items[0]).toMatchObject({ referenceCode: p.code, status: 'COMPLETED' });
    });

    it('PIN salah 5× → terkunci (423) + tiket admin prioritas tinggi', async () => {
      const s = await sender();
      const p = await send(s);
      await toInTransit(p);
      const wrongPin = p.pin === '9999' ? '8888' : '9999';
      for (let i = 4; i >= 1; i--) {
        const r = await courierAct(p.id, 'deliver', { pin: wrongPin }).expect(400);
        expect(r.body.details.remainingAttempts).toBe(i);
      }
      const locked = await courierAct(p.id, 'deliver', { pin: wrongPin }).expect(423);
      expect(locked.body).toMatchObject({
        code: 'PARCEL_PIN_LOCKED',
        details: { ticketCode: expect.stringMatching(/^KND-\d+$/) },
      });
      // PIN benar pun ditolak setelah terkunci
      await courierAct(p.id, 'deliver', { pin: p.pin }).expect(423);

      const view = await http()
        .get(`/api/v1/parcels/${p.id}`)
        .set('Authorization', s.token)
        .expect(200);
      expect(view.body).toMatchObject({ status: 'IN_TRANSIT', pinLocked: true });
      const cview = await http()
        .get(`/api/v1/courier/parcels/${p.id}`)
        .set('Authorization', courier.token)
        .expect(200);
      expect(cview.body).toMatchObject({ pinLocked: true, pinAttemptsLeft: 0, actions: [] });

      const tickets = await http()
        .get('/api/v1/admin/tickets?status=OPEN&limit=100')
        .set('Authorization', admin)
        .expect(200);
      const t = (tickets.body.items as { subject: { id: string } }[]).find(
        (x) => x.subject.id === p.id,
      );
      expect(t).toMatchObject({
        code: locked.body.details.ticketCode,
        category: 'PIN_LOCKED',
        priority: 'HIGH',
        reporter: null,
        subject: { type: 'PARCEL', id: p.id, code: p.code },
        overdue: false,
        escalatedAt: null,
      });
      await http().get('/api/v1/admin/tickets').set('Authorization', s.token).expect(403);
      expect(await balances(ctx, s.token)).toMatchObject({ held: 18_000 }); // belum dibayarkan
    });
  });

  describe('pembatalan & kurir tidak ditemukan', () => {
    it('batal saat mencari kurir dan saat kurir menuju jemput → refund penuh; kurir melihat Rp0 (K12)', async () => {
      const s = await sender();
      const a = await send(s);
      await http()
        .post(`/api/v1/parcels/${a.id}/cancel`)
        .set('Authorization', s.token)
        .send({ reason: 'OTHER' })
        .expect(400);
      await http()
        .post(`/api/v1/parcels/${a.id}/cancel`)
        .set('Authorization', s.token)
        .send({ reason: 'WRONG_ADDRESS' })
        .expect(200);

      const b = await send(s);
      await parcels().assignCourier(b.id, courier.userId);
      const r = await http()
        .post(`/api/v1/parcels/${b.id}/cancel`)
        .set('Authorization', s.token)
        .send({ reason: 'NOT_READY' })
        .expect(200);
      expect(r.body).toMatchObject({
        status: 'CANCELLED_BY_CUSTOMER',
        pin: null,
        canCancel: false,
      });
      expect(await balances(ctx, s.token)).toEqual({ available: s.funded, held: 0 });

      const k12 = await http()
        .get(`/api/v1/courier/parcels/${b.id}`)
        .set('Authorization', courier.token)
        .expect(200);
      expect(k12.body).toMatchObject({
        status: 'CANCELLED_BY_CUSTOMER',
        statusLabel: 'Dibatalkan pengirim',
        cancelReason: 'NOT_READY',
        courierEarning: 0,
      });
      await courierAct(b.id, 'pickup', { proofPublicId: 'x' }).expect(409);
    });

    it('15 menit tanpa kurir → NO_COURIER (05l) + refund; tidak bisa ditugaskan lagi', async () => {
      const s = await sender();
      const p = await send(s);
      await prisma().parcel.update({
        where: { id: p.id },
        data: { searchDeadline: new Date(Date.now() - 1000) },
      });
      await parcels().expireSearch(p.id); // sapuan tiap menit bisa lebih dulu — hasil akhirnya sama
      expect(await parcels().expireSearch(p.id)).toBe(false);
      const view = await http()
        .get(`/api/v1/parcels/${p.id}`)
        .set('Authorization', s.token)
        .expect(200);
      expect(view.body).toMatchObject({
        status: 'NO_COURIER',
        statusLabel: 'Kurir tidak ditemukan',
      });
      expect(await balances(ctx, s.token)).toEqual({ available: s.funded, held: 0 });
      await expect(parcels().assignCourier(p.id, courier.userId)).rejects.toThrow();
    });
  });

  describe('riwayat & akses', () => {
    it('riwayat gabungan makanan + kirim barang per tab (06)', async () => {
      const s = await sender(200_000);
      // Pesanan makanan di warung uji
      const shopId = (
        await http().get('/api/v1/merchant/shop').set('Authorization', merchant.token)
      ).body.id;
      const cat = await http()
        .post('/api/v1/merchant/menu-categories')
        .set('Authorization', merchant.token)
        .send({ name: 'Menu' });
      const item = await http()
        .post('/api/v1/merchant/menu-items')
        .set('Authorization', merchant.token)
        .send({ categoryId: cat.body.id, name: 'Nasi goreng', price: 20_000 })
        .expect(201);
      const q = await http()
        .post('/api/v1/pricing/quote')
        .set('Authorization', s.token)
        .send({
          shopId,
          addressId: s.addressId,
          items: [{ menuItemId: item.body.id, qty: 1 }],
          promoId: null,
        })
        .expect(200);
      const food = await http()
        .post('/api/v1/orders')
        .set('Authorization', s.token)
        .set('Idempotency-Key', randomUUID())
        .send({
          shopId,
          addressId: s.addressId,
          items: [{ menuItemId: item.body.id, qty: 1 }],
          promoId: null,
          expectedTotal: q.body.total,
        })
        .expect(201);
      const old = await send(s);
      await http()
        .post(`/api/v1/parcels/${old.id}/cancel`)
        .set('Authorization', s.token)
        .send({ reason: 'WRONG_ADDRESS' })
        .expect(200);
      const latest = await send(s);

      const tab = async (t: string) =>
        (await http().get(`/api/v1/history?tab=${t}`).set('Authorization', s.token).expect(200))
          .body as {
          items: { id: string; kind: string; title: string; subtitle: string; active: boolean }[];
          meta: { total: number };
        };
      const all = await tab('ALL');
      expect(all.items.map((i) => i.id)).toEqual([latest.id, old.id, food.body.id]);
      expect(all.meta.total).toBe(3);
      expect(all.items[0]).toMatchObject({
        kind: 'PARCEL',
        title: 'Paket ke Jl. Melati No. 12',
        subtitle: 'Kirim barang · sedang',
        active: true,
      });
      expect(all.items[2]).toMatchObject({
        kind: 'FOOD',
        subtitle: 'Makanan · 1 item',
        active: true,
      });
      expect((await tab('ACTIVE')).items.map((i) => i.id)).toEqual([latest.id, food.body.id]);
      expect((await tab('FOOD')).items.map((i) => i.id)).toEqual([food.body.id]);
      expect((await tab('PARCEL')).items.map((i) => i.id)).toEqual([latest.id, old.id]);

      const page2 = await http()
        .get('/api/v1/history?tab=ALL&page=2&limit=2')
        .set('Authorization', s.token)
        .expect(200);
      expect((page2.body.items as { id: string }[]).map((i) => i.id)).toEqual([food.body.id]);
    });

    it('IDOR & hapus akun selama kiriman berjalan', async () => {
      const s = await sender();
      const p = await send(s);
      const stranger = await sender(0);
      await http().get(`/api/v1/parcels/${p.id}`).set('Authorization', stranger.token).expect(404);
      await http()
        .post(`/api/v1/parcels/${p.id}/cancel`)
        .set('Authorization', stranger.token)
        .send({ reason: 'WRONG_ADDRESS' })
        .expect(404);
      await http()
        .get(`/api/v1/courier/parcels/${p.id}`)
        .set('Authorization', courier.token)
        .expect(404);
      await http().get(`/api/v1/parcels/${p.id}`).set('Authorization', courier.token).expect(403);

      const del = await http().delete('/api/v1/me').set('Authorization', s.token).expect(409);
      expect(del.body.details.reasons).toContain('Masih ada kiriman yang berjalan.');
    });
  });
});
