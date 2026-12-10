import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io-client';
import request from 'supertest';
import { DAY_MS, toWibDate } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { OrdersService } from '@/modules/orders/orders.service';
import { ShopsService } from '@/modules/shops/shops.service';
import { registerAndVerify } from '../utils/auth-helpers';
import { createTestApp } from '../utils/create-test-app';
import {
  activeCourier,
  activeMerchant,
  createAdmin,
  type Ctx,
  menuCategoryId,
  offsetKm,
  randomBase,
  type RegisteredPartner,
  SETUP_TIMEOUT_MS,
} from '../utils/partner-helpers';
import { connectSocket, listen, nextEvent } from '../utils/socket-helpers';
import { fundCustomer } from '../utils/wallet-helpers';

interface OrderBody {
  id: string;
  code: string;
  status: string;
}

/**
 * Operasional warung: laporan penjualan (M14), pengaturan terima otomatis / batas pesanan,
 * tutup sementara, hari libur, dan chat kurir ↔ warung.
 */
describe('Operasional warung (e2e)', () => {
  let ctx: Ctx;
  let base: string;
  let admin: string;
  let merchant: RegisteredPartner;
  let courier: RegisteredPartner;
  let otherCourier: RegisteredPartner;
  let shopId: string;
  let menu: { bakmi: string; esteh: string };
  let loc: { lat: number; lng: number };
  const sockets: Socket[] = [];
  const http = () => request(ctx.app.getHttpServer());
  const prisma = () => ctx.app.get(PrismaService);
  const auth = () => ({ Authorization: merchant.token });

  beforeAll(async () => {
    ctx = await createTestApp();
    base = await listen(ctx.app);
    admin = await createAdmin(ctx);
    loc = randomBase();
    merchant = await activeMerchant(ctx, admin, { name: 'Bakmi Operasional', location: loc });
    courier = await activeCourier(ctx, admin, { name: 'Andi Pratama' });
    otherCourier = await activeCourier(ctx, admin, { name: 'Budi Santoso' });
    shopId = (await http().get('/api/v1/merchant/shop').set(auth())).body.id as string;
    const categoryId = await menuCategoryId(ctx, merchant.token);
    const item = async (name: string, price: number) =>
      (
        await http()
          .post('/api/v1/merchant/menu-items')
          .set(auth())
          .send({ categoryId: categoryId, name, price })
          .expect(201)
      ).body.id as string;
    menu = { bakmi: await item('Bakmi ayam', 20_000), esteh: await item('Es teh manis', 5_000) };
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    for (const s of sockets) s.close();
    await ctx?.app.close();
  });

  async function customer() {
    const { login } = await registerAndVerify(http, ctx.mail, 'operasional');
    const token = `Bearer ${login.body.accessToken as string}`;
    const addr = await http()
      .post('/api/v1/me/addresses')
      .set('Authorization', token)
      .send({
        label: 'Rumah',
        address: 'Jl. Melati No. 12',
        receiverName: 'Sinta Rahma',
        receiverPhone: '081234567890',
        location: offsetKm(loc, 1),
      })
      .expect(201);
    await fundCustomer(ctx, admin, token, 300_000);
    return { token, id: login.body.user.id as string, addressId: addr.body.id as string };
  }

  const cartBody = (c: { addressId: string }, qty = 1) => ({
    shopId,
    addressId: c.addressId,
    items: [
      { menuItemId: menu.bakmi, qty },
      { menuItemId: menu.esteh, qty: 1 },
    ],
    promoId: null,
  });

  /** Quote lalu checkout; `status` = status yang diharapkan (null = tidak diperiksa). */
  async function checkout(
    c: { token: string; addressId: string },
    qty = 1,
    status: number | null = null,
  ) {
    const q = await http()
      .post('/api/v1/pricing/quote')
      .set('Authorization', c.token)
      .send(cartBody(c, qty))
      .expect(200);
    return http()
      .post('/api/v1/orders')
      .set('Authorization', c.token)
      .set('Idempotency-Key', randomUUID())
      .send({ ...cartBody(c, qty), expectedTotal: q.body.total })
      .expect((r) => {
        if (status !== null) expect(r.status).toBe(status);
      });
  }

  const m = (id: string, action: string, body: object = {}) =>
    http().post(`/api/v1/merchant/orders/${id}/${action}`).set(auth()).send(body);

  async function deliver(o: OrderBody, by = courier) {
    if (o.status === 'PENDING_MERCHANT') await m(o.id, 'accept', { prepMinutes: 10 }).expect(200);
    await m(o.id, 'start-cooking').expect(200);
    await m(o.id, 'ready').expect(200);
    await ctx.app.get(OrdersService).assignCourier(o.id, by.userId);
    await m(o.id, 'hand-over').expect(200);
    await http()
      .post(`/api/v1/courier/orders/${o.id}/deliver`)
      .set('Authorization', by.token)
      .expect(200);
  }

  const publicShop = async () =>
    (await http().get(`/api/v1/shops/${shopId}`).expect(200)).body as {
      openState: {
        isOpen: boolean;
        reason: string | null;
        nextOpenAt: string | null;
        busy: boolean;
      };
    };

  describe('laporan penjualan (M14)', () => {
    it('kosong: seri terisi nol, rata-rata 0; validasi period; peran lain 403', async () => {
      const r = await http()
        .get('/api/v1/merchant/reports/sales?period=7D')
        .set(auth())
        .expect(200);
      expect(r.body).toMatchObject({
        period: '7D',
        to: toWibDate(new Date()),
        totals: {
          grossSales: 0,
          commission: 0,
          netEarnings: 0,
          completedOrders: 0,
          averageOrder: 0,
        },
        topItems: [],
      });
      expect(r.body.series).toHaveLength(7);
      await http().get('/api/v1/merchant/reports/sales?period=1Y').set(auth()).expect(400);
      await http()
        .get('/api/v1/merchant/reports/sales')
        .set('Authorization', courier.token)
        .expect(403);
    });

    it('hanya pesanan DELIVERED; total, komisi, seri hari ini & menu terlaris', async () => {
      const c = await customer();
      const done = (await checkout(c, 2, 201)).body as OrderBody;
      await deliver(done);
      // Pesanan yang belum selesai tidak dihitung.
      await checkout(c, 1, 201);

      const r = await http()
        .get('/api/v1/merchant/reports/sales?period=TODAY')
        .set(auth())
        .expect(200);
      const order = await prisma().order.findUniqueOrThrow({ where: { id: done.id } });
      const gross = order.subtotal - order.itemDiscount;
      expect(r.body.totals).toEqual({
        grossSales: gross,
        commission: gross - order.merchantEarning,
        netEarnings: order.merchantEarning,
        completedOrders: 1,
        averageOrder: gross,
      });
      expect(r.body.commissionPct).toBe(order.commissionPct);
      expect(r.body.series).toEqual([
        {
          date: toWibDate(new Date()),
          netEarnings: order.merchantEarning,
          orders: 1,
          items: [
            { menuItemId: menu.bakmi, name: 'Bakmi ayam', qty: 2 },
            { menuItemId: menu.esteh, name: 'Es teh manis', qty: 1 },
          ],
          otherMenus: 0,
          otherQty: 0,
        },
      ]);
      expect(r.body.topItems).toEqual([
        { menuItemId: menu.bakmi, name: 'Bakmi ayam', qty: 2 },
        { menuItemId: menu.esteh, name: 'Es teh manis', qty: 1 },
      ]);
    });
  });

  describe('pengaturan, batas pesanan & terima otomatis', () => {
    afterEach(async () => {
      await http()
        .patch('/api/v1/merchant/shop/settings')
        .set(auth())
        .send({ autoAccept: false, maxActiveOrders: null })
        .expect(200);
      // Bersihkan pesanan berjalan agar test lain tidak terkena batas.
      await prisma().order.updateMany({
        where: { shopId, status: { in: ['PENDING_MERCHANT', 'ACCEPTED', 'COOKING'] } },
        data: { status: 'REJECTED', cancelledAt: new Date() },
      });
    });

    it('GET/PATCH settings + validasi; ikut di respons M10', async () => {
      const s = await http().get('/api/v1/merchant/shop/settings').set(auth()).expect(200);
      expect(s.body).toEqual({
        autoAccept: false,
        defaultPrepMinutes: 15,
        maxActiveOrders: null,
        breakUntil: null,
      });
      for (const bad of [
        { defaultPrepMinutes: 25 },
        { maxActiveOrders: 0 },
        { maxActiveOrders: 51 },
      ]) {
        await http().patch('/api/v1/merchant/shop/settings').set(auth()).send(bad).expect(400);
      }
      const u = await http()
        .patch('/api/v1/merchant/shop/settings')
        .set(auth())
        .send({ autoAccept: true, defaultPrepMinutes: 20, maxActiveOrders: 3 })
        .expect(200);
      expect(u.body).toMatchObject({
        autoAccept: true,
        defaultPrepMinutes: 20,
        maxActiveOrders: 3,
      });
      const shop = await http().get('/api/v1/merchant/shop').set(auth()).expect(200);
      expect(shop.body.settings).toMatchObject({ autoAccept: true, maxActiveOrders: 3 });
      expect(shop.body.holidays).toEqual([]);
    });

    it('terima otomatis: pesanan langsung ACCEPTED dengan siap dalam bawaan', async () => {
      await http()
        .patch('/api/v1/merchant/shop/settings')
        .set(auth())
        .send({ autoAccept: true, defaultPrepMinutes: 20 })
        .expect(200);
      const c = await customer();
      const o = (await checkout(c, 1, 201)).body as OrderBody;
      expect(o.status).toBe('ACCEPTED');
      const row = await prisma().order.findUniqueOrThrow({ where: { id: o.id } });
      expect(row.prepMinutes).toBe(20);
      const ev = await prisma().orderEvent.findFirst({
        where: { orderId: o.id, toStatus: 'ACCEPTED' },
      });
      expect(ev).toMatchObject({ actorRole: 'MERCHANT', note: 'AUTO_ACCEPT' });
    });

    it('batas pesanan berjalan: penuh → 409 SHOP_BUSY + openState.busy; turun → bisa lagi', async () => {
      await http()
        .patch('/api/v1/merchant/shop/settings')
        .set(auth())
        .send({ maxActiveOrders: 1 })
        .expect(200);
      const c = await customer();
      const first = (await checkout(c, 1, 201)).body as OrderBody;
      expect((await publicShop()).openState.busy).toBe(true);

      const busy = await checkout(c, 1, 409);
      expect(busy.body).toMatchObject({
        code: 'SHOP_BUSY',
        message: 'Warung sedang ramai, coba lagi sebentar lagi.',
      });
      const q = await http()
        .post('/api/v1/pricing/quote')
        .set('Authorization', c.token)
        .send(cartBody(c))
        .expect(200);
      expect(q.body.orderable).toMatchObject({ ok: false, shopState: { busy: true } });

      await m(first.id, 'reject', { reason: 'Bahan habis' }).expect(200);
      expect((await publicShop()).openState.busy).toBe(false);
      await checkout(c, 1, 201);
    });

    it('balapan checkout pada batas 1 → tepat satu berhasil', async () => {
      await http()
        .patch('/api/v1/merchant/shop/settings')
        .set(auth())
        .send({ maxActiveOrders: 1 })
        .expect(200);
      const [a, b] = await Promise.all([customer(), customer()]);
      const res = await Promise.all([checkout(a), checkout(b)]);
      expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
    });
  });

  describe('tutup sementara', () => {
    afterEach(async () => {
      await http().patch('/api/v1/merchant/shop/status').set(auth()).send({ opStatus: 'OPEN' });
    });

    it('validasi tepat satu pilihan', async () => {
      for (const bad of [{}, { minutes: 30, untilEndOfDay: true }, { minutes: 45 }]) {
        await http().post('/api/v1/merchant/shop/pause').set(auth()).send(bad).expect(400);
      }
    });

    it('jeda 30 menit → BREAK + nextOpenAt = breakUntil; checkout 409 SHOP_CLOSED', async () => {
      const r = await http()
        .post('/api/v1/merchant/shop/pause')
        .set(auth())
        .send({ minutes: 30 })
        .expect(200);
      expect(r.body.opStatus).toBe('BREAK');
      const until = new Date(r.body.settings.breakUntil as string).getTime();
      expect(Math.abs(until - (Date.now() + 30 * 60_000))).toBeLessThan(60_000);
      const pub = await publicShop();
      expect(pub.openState).toMatchObject({ isOpen: false, reason: 'BREAK' });
      expect(new Date(pub.openState.nextOpenAt!).getTime()).toBe(until);

      const c = await customer();
      expect((await checkout(c, 1, 409)).body.code).toBe('SHOP_CLOSED');
    });

    it('breakUntil lewat → pelanggan langsung melihat buka; dibuka permanen (OPEN, breakUntil null)', async () => {
      await prisma().shop.update({
        where: { id: shopId },
        data: { opStatus: 'BREAK', breakUntil: new Date(Date.now() - 1000) },
      });
      expect((await publicShop()).openState.isOpen).toBe(true);
      // Job/sapuan mungkin sudah lebih dulu; hasil akhirnya sama.
      await ctx.app.get(ShopsService).reopenExpiredBreaks();
      const shop = await prisma().shop.findUniqueOrThrow({ where: { id: shopId } });
      expect(shop).toMatchObject({ opStatus: 'OPEN', breakUntil: null });
    });

    it('tombol status menghapus breakUntil; BREAK manual tanpa buka otomatis', async () => {
      await http().post('/api/v1/merchant/shop/pause').set(auth()).send({ untilEndOfDay: true });
      const r = await http()
        .patch('/api/v1/merchant/shop/status')
        .set(auth())
        .send({ opStatus: 'BREAK' })
        .expect(200);
      expect(r.body.settings.breakUntil).toBeNull();
      expect(r.body.openState).toMatchObject({ reason: 'BREAK', nextOpenAt: null });
    });
  });

  describe('hari libur', () => {
    it('CRUD, 409 tanggal ganda, validasi, libur hari ini → HOLIDAY & checkout ditolak', async () => {
      const today = toWibDate(new Date());
      const later = toWibDate(new Date(Date.now() + 20 * DAY_MS));
      await http()
        .post('/api/v1/merchant/shop/holidays')
        .set(auth())
        .send({ date: toWibDate(new Date(Date.now() - DAY_MS)) })
        .expect(400);
      await http()
        .post('/api/v1/merchant/shop/holidays')
        .set(auth())
        .send({ date: later, note: 'x'.repeat(61) })
        .expect(400);
      const h2 = await http()
        .post('/api/v1/merchant/shop/holidays')
        .set(auth())
        .send({ date: later, note: 'Acara keluarga', closesEarlyAt: '15:00' })
        .expect(201);
      expect(h2.body).toMatchObject({
        date: later,
        note: 'Acara keluarga',
        closesEarlyAt: '15:00',
      });
      const dup = await http()
        .post('/api/v1/merchant/shop/holidays')
        .set(auth())
        .send({ date: later })
        .expect(409);
      expect(dup.body.code).toBe('CONFLICT');

      const h1 = await http()
        .post('/api/v1/merchant/shop/holidays')
        .set(auth())
        .send({ date: today })
        .expect(201);
      const list = await http().get('/api/v1/merchant/shop/holidays').set(auth()).expect(200);
      expect((list.body as { date: string }[]).map((h) => h.date)).toEqual([today, later]);

      const pub = await publicShop();
      expect(pub.openState).toMatchObject({ isOpen: false, reason: 'HOLIDAY' });
      expect(toWibDate(new Date(pub.openState.nextOpenAt!))).not.toBe(today);
      const c = await customer();
      const closed = await checkout(c, 1, 409);
      expect(closed.body).toMatchObject({ code: 'SHOP_CLOSED', details: { reason: 'HOLIDAY' } });

      await http()
        .delete(`/api/v1/merchant/shop/holidays/${h1.body.id as string}`)
        .set(auth())
        .expect(204);
      await http()
        .delete(`/api/v1/merchant/shop/holidays/${h1.body.id as string}`)
        .set(auth())
        .expect(404);
      await http()
        .delete(`/api/v1/merchant/shop/holidays/${h2.body.id as string}`)
        .set(auth())
        .expect(204);
      expect((await publicShop()).openState.isOpen).toBe(true);
    });
  });

  describe('chat kurir ↔ warung', () => {
    it('dibuka warung & kurir, push socket, kurir lama kehilangan akses, ditutup saat selesai', async () => {
      const c = await customer();
      const o = (await checkout(c, 1, 201)).body as OrderBody;
      await m(o.id, 'accept', { prepMinutes: 10 }).expect(200);
      const open = (token: string) =>
        http()
          .post('/api/v1/chats')
          .set('Authorization', token)
          .send({ type: 'FOOD', jobId: o.id, channel: 'COURIER_MERCHANT' });

      // Belum ada kurir → 409 untuk warung; pelanggan bukan peserta → 404.
      expect((await open(merchant.token).expect(409)).body.code).toBe('CHAT_UNAVAILABLE');
      await open(c.token).expect(404);

      await m(o.id, 'start-cooking').expect(200);
      await ctx.app.get(OrdersService).assignCourier(o.id, courier.userId);
      const byMerchant = await open(merchant.token).expect(200);
      expect(byMerchant.body).toMatchObject({
        channel: 'COURIER_MERCHANT',
        counterpart: { id: courier.userId, role: 'COURIER', name: 'Andi P.' },
        closed: false,
      });
      const byCourier = await open(courier.token).expect(200);
      expect(byCourier.body.id).toBe(byMerchant.body.id);
      expect(byCourier.body.counterpart).toMatchObject({
        role: 'MERCHANT',
        name: 'Bakmi Operasional',
      });
      await open(otherCourier.token).expect(404);
      await open(c.token).expect(404);

      const ks = await connectSocket(base, courier.token);
      sockets.push(ks);
      const pushed = nextEvent<{ body: string; mine: boolean }>(ks, 'chat:message');
      const threadId = byMerchant.body.id as string;
      await http()
        .post(`/api/v1/chats/${threadId}/messages`)
        .set(auth())
        .send({ body: 'Pesanan siap 5 menit lagi.' })
        .expect(201);
      expect(await pushed).toMatchObject({ body: 'Pesanan siap 5 menit lagi.', mine: false });

      const courierList = await http().get('/api/v1/chats').set('Authorization', courier.token);
      expect((courierList.body as { id: string }[]).find((t) => t.id === threadId)).toMatchObject({
        unread: 1,
        counterpart: { role: 'MERCHANT' },
      });
      // Pelanggan tidak melihat chat kurir↔warung.
      const customerList = await http().get('/api/v1/chats').set('Authorization', c.token);
      expect((customerList.body as { id: string }[]).some((t) => t.id === threadId)).toBe(false);

      // Kurir diganti (hook penugasan memancarkan courierAssigned) → kurir lama 404 & chat:closed.
      const closedForOld = nextEvent<{ threadId: string }>(ks, 'chat:closed');
      await prisma().order.update({ where: { id: o.id }, data: { courierId: null } });
      await ctx.app.get(OrdersService).assignCourier(o.id, otherCourier.userId);
      expect(await closedForOld).toEqual({ threadId });
      await http()
        .get(`/api/v1/chats/${threadId}/messages`)
        .set('Authorization', courier.token)
        .expect(404);
      const newCourier = await open(otherCourier.token).expect(200);
      expect(newCourier.body.id).toBe(threadId);

      // Selesai → chat ditutup.
      await m(o.id, 'ready').expect(200);
      await m(o.id, 'hand-over').expect(200);
      await http()
        .post(`/api/v1/courier/orders/${o.id}/deliver`)
        .set('Authorization', otherCourier.token)
        .expect(200);
      const send = await http()
        .post(`/api/v1/chats/${threadId}/messages`)
        .set(auth())
        .send({ body: 'Terima kasih' })
        .expect(409);
      expect(send.body.code).toBe('CHAT_CLOSED');
    });
  });
});
