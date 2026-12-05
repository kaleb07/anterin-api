import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { toWibDate } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { OrdersService } from '@/modules/orders/orders.service';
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
import { balances, fundCustomer } from '../utils/wallet-helpers';

interface Order {
  id: string;
  code: string;
  status: string;
  statusLabel: string;
  canCancel: boolean;
  actions: string[];
  payment: { total: number; itemDiscount: number; subtotal: number; deliveryFee: number };
  timeline: { step: string; at: string | null }[];
  courier: { name: string; plate: string } | null;
  shop: {
    id: string;
    name: string;
    address: string;
    location: { lat: number; lng: number };
    logoUrl: string | null;
  };
}

describe('Pesanan makanan (e2e)', () => {
  let ctx: Ctx;
  let admin: string;
  let merchant: RegisteredPartner;
  let otherMerchant: RegisteredPartner;
  let courier: RegisteredPartner;
  let shopId: string;
  let menu: { bakmi: string; esteh: string; habis: string };
  let base: { lat: number; lng: number };
  const http = () => request(ctx.app.getHttpServer());
  const prisma = () => ctx.app.get(PrismaService);
  const orders = () => ctx.app.get(OrdersService);

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await createAdmin(ctx);
    base = randomBase();
    merchant = await activeMerchant(ctx, admin, { name: 'Bakmi Jaya Order', location: base });
    otherMerchant = await activeMerchant(ctx, admin, { location: offsetKm(base, 2) });
    courier = await activeCourier(ctx, admin);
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
      habis: await item('Pangsit goreng', 15_000),
    };
    await http()
      .patch(`/api/v1/merchant/menu-items/${menu.habis}/availability`)
      .set('Authorization', merchant.token)
      .send({ isAvailable: false })
      .expect(200);
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    await ctx?.app.close();
  });

  /** Pelanggan baru dengan alamat ±1 km dari warung dan (opsional) saldo. */
  async function customer(fund = 200_000) {
    const { login } = await registerAndVerify(http, ctx.mail, 'pesan');
    const token = `Bearer ${login.body.accessToken as string}`;
    const addr = await http()
      .post('/api/v1/me/addresses')
      .set('Authorization', token)
      .send({
        label: 'Rumah',
        address: 'Jl. Melati No. 12',
        note: 'Pagar hijau',
        receiverName: 'Sinta Rahma',
        receiverPhone: '081234567890',
        location: offsetKm(base, 1),
      })
      .expect(201);
    const funded = fund ? await fundCustomer(ctx, admin, token, fund) : 0;
    return { token, id: login.body.user.id as string, addressId: addr.body.id as string, funded };
  }

  const cart = [
    { menuItemId: () => menu.bakmi, qty: 2, note: 'Pedas' },
    { menuItemId: () => menu.esteh, qty: 1 },
  ];
  const items = () => cart.map((c) => ({ ...c, menuItemId: c.menuItemId() }));

  async function quoteTotal(token: string, addressId: string, promoId?: string | null) {
    const q = await http()
      .post('/api/v1/pricing/quote')
      .set('Authorization', token)
      .send({
        shopId,
        addressId,
        items: items().map(({ menuItemId, qty }) => ({ menuItemId, qty })),
        promoId,
      })
      .expect(200);
    return q.body as { total: number; appliedPromoId: string | null };
  }

  function checkout(token: string, body: object, key = randomUUID()) {
    return http()
      .post('/api/v1/orders')
      .set('Authorization', token)
      .set('Idempotency-Key', key)
      .send(body);
  }

  async function placeOrder(
    c: { token: string; addressId: string },
    promoId: string | null = null,
  ) {
    const q = await quoteTotal(c.token, c.addressId, promoId);
    const r = await checkout(c.token, {
      shopId,
      addressId: c.addressId,
      items: items(),
      promoId,
      expectedTotal: q.total,
      courierNote: 'Titip satpam',
      shopNote: 'Tanpa daun bawang',
    }).expect(201);
    return r.body as Order;
  }

  const merchantAct = (id: string, action: string, body: object = {}, token = merchant.token) =>
    http().post(`/api/v1/merchant/orders/${id}/${action}`).set('Authorization', token).send(body);

  const getOrder = async (token: string, id: string) =>
    (await http().get(`/api/v1/orders/${id}`).set('Authorization', token).expect(200))
      .body as Order;

  describe('checkout (04b)', () => {
    it('validasi: Idempotency-Key, total berubah, menu ganda, menu habis, saldo kurang', async () => {
      const c = await customer();
      const q = await quoteTotal(c.token, c.addressId, null);
      const body = {
        shopId,
        addressId: c.addressId,
        items: items(),
        promoId: null,
        expectedTotal: q.total,
      };

      await http().post('/api/v1/orders').set('Authorization', c.token).send(body).expect(400);

      const changed = await checkout(c.token, { ...body, expectedTotal: q.total - 1 }).expect(409);
      expect(changed.body.code).toBe('ORDER_PRICE_CHANGED');
      expect(changed.body.details.total).toBe(q.total);

      const dup = await checkout(c.token, {
        ...body,
        items: [...items(), { menuItemId: menu.bakmi, qty: 1 }],
      }).expect(400);
      expect(dup.body.details).toEqual([expect.objectContaining({ field: 'items' })]);

      const habis = await checkout(c.token, {
        ...body,
        items: [{ menuItemId: menu.habis, qty: 1 }],
        expectedTotal: 0,
      }).expect(409);
      expect(habis.body.code).toBe('MENU_ITEM_UNAVAILABLE');

      const poor = await customer(0);
      const short = await checkout(poor.token, { ...body, addressId: poor.addressId }).expect(409);
      expect(short.body.code).toBe('INSUFFICIENT_BALANCE');
      expect(await prisma().order.count({ where: { customerId: poor.id } })).toBe(0);
      expect(await balances(ctx, c.token)).toMatchObject({ held: 0 });
    });

    it('ulang dengan Idempotency-Key sama → pesanan yang sama, saldo ditahan sekali', async () => {
      const c = await customer();
      const q = await quoteTotal(c.token, c.addressId, null);
      const body = {
        shopId,
        addressId: c.addressId,
        items: items(),
        promoId: null,
        expectedTotal: q.total,
      };
      const key = randomUUID();
      const a = await checkout(c.token, body, key).expect(201);
      const b = await checkout(c.token, body, key).expect(201);
      expect(b.body.id).toBe(a.body.id);
      expect(await prisma().order.count({ where: { customerId: c.id } })).toBe(1);
      expect(await balances(ctx, c.token)).toEqual({
        available: c.funded - q.total,
        held: q.total,
      });
    });
  });

  describe('alur penuh', () => {
    it('dibuat → diterima → dimasak → siap → diserahkan → selesai; saldo dibagi lewat ledger', async () => {
      const c = await customer();
      const o = await placeOrder(c);
      expect(o).toMatchObject({
        code: expect.stringMatching(/^ANT-\d+$/),
        status: 'PENDING_MERCHANT',
        statusLabel: 'Menunggu warung',
        canCancel: true,
        actions: ['CANCEL'],
      });
      expect(o.payment.total).toBeGreaterThan(0);
      // Marker warung di peta lacak (05c)
      expect(o.shop).toEqual({
        id: shopId,
        name: 'Bakmi Jaya Order',
        address: expect.any(String),
        location: { lat: expect.closeTo(base.lat, 6), lng: expect.closeTo(base.lng, 6) },
        logoUrl: null,
      });
      const list = await http()
        .get('/api/v1/orders?tab=ACTIVE')
        .set('Authorization', c.token)
        .expect(200);
      expect((list.body.items as Order[]).find((x) => x.id === o.id)?.shop).toEqual(o.shop);
      expect(await balances(ctx, c.token)).toEqual({
        available: c.funded - o.payment.total,
        held: o.payment.total,
      });

      // M01: kartu pesanan baru + pendapatan warung
      const ov = await http()
        .get('/api/v1/merchant/orders/overview')
        .set('Authorization', merchant.token)
        .expect(200);
      const card = (ov.body.incoming as { id: string }[]).find((x) => x.id === o.id) as unknown as {
        customerName: string;
        merchantEarning: number;
        commission: number;
        actions: string[];
        items: { note: string | null }[];
        shopNote: string;
      };
      expect(card).toMatchObject({
        customerName: 'Pengguna U.',
        merchantEarning: 50_000 - 5_000,
        commission: 5_000,
        shopNote: 'Tanpa daun bawang',
      });
      expect(card.actions.sort()).toEqual(['ACCEPT', 'REJECT']);
      expect(card.items[0].note).toBe('Pedas');

      // Transisi ilegal ditolak 409
      const early = await merchantAct(o.id, 'ready').expect(409);
      expect(early.body.code).toBe('ORDER_INVALID_TRANSITION');
      await merchantAct(o.id, 'accept', { prepMinutes: 12 }).expect(400);
      expect((await merchantAct(o.id, 'accept', { prepMinutes: 15 }).expect(200)).body.status).toBe(
        'ACCEPTED',
      );
      expect((await merchantAct(o.id, 'start-cooking').expect(200)).body.status).toBe('COOKING');

      // Sejak dimasak pelanggan tidak bisa membatalkan
      const noCancel = await http()
        .post(`/api/v1/orders/${o.id}/cancel`)
        .set('Authorization', c.token)
        .send({ reason: 'WRONG_MENU' })
        .expect(409);
      expect(noCancel.body.code).toBe('ORDER_NOT_CANCELLABLE');
      expect((await getOrder(c.token, o.id)).canCancel).toBe(false);

      await merchantAct(o.id, 'ready').expect(200);
      const noCourier = await merchantAct(o.id, 'hand-over').expect(409);
      expect(noCourier.body.code).toBe('ORDER_COURIER_NOT_ASSIGNED');

      // Hook penugasan kurir (dispatch Fase 8)
      await orders().assignCourier(o.id, courier.userId);
      await expect(orders().assignCourier(o.id, courier.userId)).rejects.toThrow();
      const tracked = await getOrder(c.token, o.id);
      expect(tracked.courier).toMatchObject({
        name: 'Andi P.',
        plate: expect.stringMatching(/^D \d{4} XY$/),
      });

      const active = await http()
        .get('/api/v1/courier/orders')
        .set('Authorization', courier.token)
        .expect(200);
      const job = (active.body.items as { id: string }[]).find((x) => x.id === o.id) as unknown as {
        courierEarning: number;
        deliveryFee: number;
        delivery: { receiverName: string; courierNote: string };
        pickup: { shopName: string };
      };
      expect(job.courierEarning).toBe(job.deliveryFee - Math.round(job.deliveryFee / 10));
      expect(job.delivery).toMatchObject({
        receiverName: 'Sinta R.',
        courierNote: 'Pagar hijau · Titip satpam',
      });
      expect(job.pickup.shopName).toBe('Bakmi Jaya Order');

      // Kurir tidak bisa menyelesaikan sebelum serah terima
      await http()
        .post(`/api/v1/courier/orders/${o.id}/deliver`)
        .set('Authorization', courier.token)
        .expect(409);
      expect((await merchantAct(o.id, 'hand-over').expect(200)).body.status).toBe('PICKED_UP');
      const done = await http()
        .post(`/api/v1/courier/orders/${o.id}/deliver`)
        .set('Authorization', courier.token)
        .expect(200);
      expect(done.body.status).toBe('DELIVERED');
      await http()
        .post(`/api/v1/courier/orders/${o.id}/deliver`)
        .set('Authorization', courier.token)
        .expect(409);

      // Ledger: pelanggan Rp0 ditahan, warung & kurir menerima bagiannya
      const row = await prisma().order.findUniqueOrThrow({ where: { id: o.id } });
      expect(await balances(ctx, c.token)).toEqual({ available: c.funded - row.total, held: 0 });
      const settle = await prisma().journalEntry.findFirstOrThrow({
        where: { referenceId: o.id, type: 'ORDER_SETTLED' },
        include: { lines: { include: { account: true } } },
      });
      const sum = (k: 'debit' | 'credit') => settle.lines.reduce((s, l) => s + l[k], 0);
      expect(sum('debit')).toBe(sum('credit'));
      const creditTo = (userId: string) =>
        settle.lines.find((l) => l.account.userId === userId && l.account.type === 'USER_AVAILABLE')
          ?.credit;
      expect(creditTo(merchant.userId)).toBe(row.merchantEarning);
      expect(creditTo(courier.userId)).toBe(row.courierEarning);

      const final = await getOrder(c.token, o.id);
      expect(final.timeline.map((s) => s.step)).toEqual([
        'CREATED',
        'ACCEPTED',
        'COOKING',
        'READY',
        'PICKED_UP',
        'DELIVERED',
      ]);
      expect(final.timeline.every((s) => s.at !== null)).toBe(true);

      // Riwayat saldo pelanggan: penahanan → "Selesai"
      const hist = await http()
        .get('/api/v1/wallet/history?direction=OUT')
        .set('Authorization', c.token)
        .expect(200);
      expect(hist.body.items[0]).toMatchObject({
        referenceCode: o.code,
        status: 'COMPLETED',
        statusLabel: 'Selesai',
        amount: -row.total,
      });

      const events = await prisma().orderEvent.findMany({ where: { orderId: o.id } });
      expect(events.map((e) => e.toStatus)).toEqual(
        expect.arrayContaining([
          'PENDING_MERCHANT',
          'ACCEPTED',
          'COOKING',
          'READY',
          'PICKED_UP',
          'DELIVERED',
        ]),
      );

      const rec = await http()
        .get('/api/v1/admin/ledger/reconciliation')
        .set('Authorization', admin)
        .expect(200);
      expect(rec.body).toMatchObject({ difference: 0, unbalancedEntries: 0 });
    });
  });

  describe('pembatalan & refund penuh', () => {
    it('pelanggan batal sebelum diterima (04d) → refund; banner warung (M01/M16) sampai ditutup', async () => {
      const c = await customer();
      const o = await placeOrder(c);
      const held = await http()
        .get('/api/v1/wallet/history?status=HELD')
        .set('Authorization', c.token)
        .expect(200);
      expect(held.body.items).toEqual([
        expect.objectContaining({ referenceCode: o.code, status: 'HELD', statusLabel: 'Ditahan' }),
      ]);

      await http()
        .post(`/api/v1/orders/${o.id}/cancel`)
        .set('Authorization', c.token)
        .send({ reason: 'OTHER' })
        .expect(400); // "Lainnya" wajib alasan
      const r = await http()
        .post(`/api/v1/orders/${o.id}/cancel`)
        .set('Authorization', c.token)
        .send({ reason: 'WRONG_ADDRESS' })
        .expect(200);
      expect(r.body).toMatchObject({
        status: 'CANCELLED_BY_CUSTOMER',
        cancelReason: 'WRONG_ADDRESS',
      });
      expect(await balances(ctx, c.token)).toEqual({ available: c.funded, held: 0 });

      const hist = await http()
        .get('/api/v1/wallet/history')
        .set('Authorization', c.token)
        .expect(200);
      expect((hist.body.items as { status: string }[]).slice(0, 2).map((i) => i.status)).toEqual([
        'SUCCESS', // refund masuk
        'RETURNED', // penahanan "Dikembalikan"
      ]);

      await merchantAct(o.id, 'accept', { prepMinutes: 10 }).expect(409);
      const ov = await http()
        .get('/api/v1/merchant/orders/overview')
        .set('Authorization', merchant.token)
        .expect(200);
      expect((ov.body.cancelledByCustomer as { id: string }[]).map((x) => x.id)).toContain(o.id);
      await merchantAct(o.id, 'acknowledge-cancel').expect(204);
      const after = await http()
        .get('/api/v1/merchant/orders/overview')
        .set('Authorization', merchant.token)
        .expect(200);
      expect((after.body.cancelledByCustomer as { id: string }[]).map((x) => x.id)).not.toContain(
        o.id,
      );
    });

    it('batal setelah diterima tapi belum dimasak (05h) tetap refund penuh', async () => {
      const c = await customer();
      const o = await placeOrder(c);
      await merchantAct(o.id, 'accept', { prepMinutes: 20 }).expect(200);
      expect((await getOrder(c.token, o.id)).canCancel).toBe(true);
      await http()
        .post(`/api/v1/orders/${o.id}/cancel`)
        .set('Authorization', c.token)
        .send({ reason: 'CHANGE_SHOP' })
        .expect(200);
      expect(await balances(ctx, c.token)).toEqual({ available: c.funded, held: 0 });
    });

    it('warung menolak → refund penuh', async () => {
      const c = await customer();
      const o = await placeOrder(c);
      await merchantAct(o.id, 'reject', {}).expect(400);
      const r = await merchantAct(o.id, 'reject', { reason: 'Bahan habis' }).expect(200);
      expect(r.body).toMatchObject({ status: 'REJECTED', cancelNote: 'Bahan habis' });
      expect(await balances(ctx, c.token)).toEqual({ available: c.funded, held: 0 });
      expect((await getOrder(c.token, o.id)).statusLabel).toBe('Ditolak warung');
    });

    it('5 menit tanpa respons → batal otomatis (04f) + refund; yang sudah diterima tidak ikut batal', async () => {
      const c = await customer();
      const late = await placeOrder(c);
      const accepted = await placeOrder(c);
      await merchantAct(accepted.id, 'accept', { prepMinutes: 10 }).expect(200);
      await prisma().order.updateMany({
        where: { id: { in: [late.id, accepted.id] } },
        data: { merchantDeadline: new Date(Date.now() - 1000) },
      });
      // Sapuan tiap menit bisa saja lebih dulu membatalkan — hasil akhirnya harus sama.
      await orders().autoCancel(late.id);
      expect(await orders().autoCancel(late.id)).toBe(false);
      expect(await orders().autoCancel(accepted.id)).toBe(false);
      expect((await getOrder(c.token, late.id)).status).toBe('AUTO_CANCELLED');
      expect((await getOrder(c.token, accepted.id)).status).toBe('ACCEPTED');
      expect(await balances(ctx, c.token)).toEqual({
        available: c.funded - accepted.payment.total,
        held: accepted.payment.total,
      });
    });

    it('balapan: batal pelanggan vs mulai masak bersamaan → tepat satu yang berhasil', async () => {
      const c = await customer();
      const o = await placeOrder(c);
      await merchantAct(o.id, 'accept', { prepMinutes: 10 }).expect(200);
      const [cancel, cook] = await Promise.all([
        http()
          .post(`/api/v1/orders/${o.id}/cancel`)
          .set('Authorization', c.token)
          .send({ reason: 'WRONG_MENU' }),
        merchantAct(o.id, 'start-cooking'),
      ]);
      expect([cancel.status, cook.status].sort()).toEqual([200, 409]);
      const b = await balances(ctx, c.token);
      expect(b.available + b.held).toBe(c.funded);
      expect(b.held).toBe(cook.status === 200 ? o.payment.total : 0);
    });
  });

  describe('promo', () => {
    it('kuota promo terpakai saat checkout dan kembali saat pesanan batal', async () => {
      const promo = await http()
        .post('/api/v1/merchant/promos')
        .set('Authorization', merchant.token)
        .send({
          title: 'Diskon 10%',
          type: 'PCT',
          percent: 10,
          maxDiscount: 10_000,
          minSubtotal: 0,
          startDate: toWibDate(new Date()),
          endDate: toWibDate(new Date(Date.now() + 5 * 86_400_000)),
          daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
          quotaTotal: 1,
          publish: true,
        })
        .expect(201);
      const promoId = promo.body.id as string;
      const c = await customer();
      const o = await placeOrder(c, promoId);
      expect(o.payment.itemDiscount).toBe(5_000);
      expect(await prisma().promo.findUniqueOrThrow({ where: { id: promoId } })).toMatchObject({
        usedCount: 1,
      });

      // Kuota habis → pelanggan lain tidak bisa memakai promo pilihan ini
      const d = await customer();
      const q = await quoteTotal(d.token, d.addressId, null);
      const rejected = await checkout(d.token, {
        shopId,
        addressId: d.addressId,
        items: items(),
        promoId,
        expectedTotal: q.total,
      }).expect(409);
      expect(rejected.body.code).toBe('PROMO_NOT_APPLICABLE');

      await http()
        .post(`/api/v1/orders/${o.id}/cancel`)
        .set('Authorization', c.token)
        .send({ reason: 'WRONG_MENU' })
        .expect(200);
      expect(await prisma().promo.findUniqueOrThrow({ where: { id: promoId } })).toMatchObject({
        usedCount: 0,
      });
      expect(await prisma().promoRedemption.count({ where: { orderId: o.id } })).toBe(0);
      await http()
        .patch(`/api/v1/merchant/promos/${promoId}/active`)
        .set('Authorization', merchant.token)
        .send({ active: false })
        .expect(200);
    });
  });

  describe('akses', () => {
    it('IDOR: pesanan orang lain 404; peran salah 403; riwayat per tab', async () => {
      const c = await customer();
      const o = await placeOrder(c);
      const stranger = await customer(0);
      await http().get(`/api/v1/orders/${o.id}`).set('Authorization', stranger.token).expect(404);
      await http()
        .post(`/api/v1/orders/${o.id}/cancel`)
        .set('Authorization', stranger.token)
        .send({ reason: 'WRONG_MENU' })
        .expect(404);
      await http()
        .get(`/api/v1/merchant/orders/${o.id}`)
        .set('Authorization', otherMerchant.token)
        .expect(404);
      await merchantAct(o.id, 'accept', { prepMinutes: 10 }, otherMerchant.token).expect(404);
      await http()
        .get(`/api/v1/courier/orders/${o.id}`)
        .set('Authorization', courier.token)
        .expect(404);
      await merchantAct(o.id, 'accept', { prepMinutes: 10 }, c.token).expect(403);
      await http().get('/api/v1/orders').set('Authorization', merchant.token).expect(403);

      const tabs = async (tab: string) =>
        (
          (await http().get(`/api/v1/orders?tab=${tab}`).set('Authorization', c.token).expect(200))
            .body.items as { id: string }[]
        ).map((x) => x.id);
      expect(await tabs('ACTIVE')).toEqual([o.id]);
      expect(await tabs('DONE')).toEqual([]);

      const merchantNew = await http()
        .get('/api/v1/merchant/orders?tab=NEW&limit=100')
        .set('Authorization', merchant.token)
        .expect(200);
      expect((merchantNew.body.items as { id: string }[]).map((x) => x.id)).toContain(o.id);
    });

    it('hapus akun ditolak selama ada pesanan berjalan (warung & pelanggan)', async () => {
      const c = await customer();
      await placeOrder(c);
      const r = await http().delete('/api/v1/me').set('Authorization', merchant.token).expect(409);
      expect(r.body.details.reasons).toContain('Masih ada pesanan yang berjalan.');
      const rc = await http().delete('/api/v1/me').set('Authorization', c.token).expect(409);
      expect(rc.body.details.reasons).toEqual(
        expect.arrayContaining(['Masih ada pesanan yang berjalan.']),
      );
    });
  });
});
