import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io-client';
import request from 'supertest';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { OrdersService } from '@/modules/orders/orders.service';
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
import { connectSocket, emitAck, listen, nextEvent } from '../utils/socket-helpers';
import { balances, fundCustomer } from '../utils/wallet-helpers';

interface OrderBody {
  id: string;
  code: string;
  status: string;
  items: { id: string; name: string; removed: boolean }[];
  payment: { total: number };
  courier: { rating: number | null } | null;
}

describe('Chat, ulasan, laporan & notifikasi (e2e)', () => {
  let ctx: Ctx;
  let base: string;
  let admin: string;
  let merchant: RegisteredPartner;
  let courier: RegisteredPartner;
  let shopId: string;
  let menu: { kopi: string; roti: string };
  let loc: { lat: number; lng: number };
  const sockets: Socket[] = [];
  const http = () => request(ctx.app.getHttpServer());
  const prisma = () => ctx.app.get(PrismaService);

  beforeAll(async () => {
    ctx = await createTestApp();
    base = await listen(ctx.app);
    admin = await createAdmin(ctx);
    loc = randomBase();
    merchant = await activeMerchant(ctx, admin, { name: 'Kopi Senja Uji', location: loc });
    courier = await activeCourier(ctx, admin, { name: 'Andi Pratama' });
    shopId = (await http().get('/api/v1/merchant/shop').set('Authorization', merchant.token)).body
      .id;
    const cat = await http()
      .post('/api/v1/merchant/menu-categories')
      .set('Authorization', merchant.token)
      .send({ name: 'Menu' });
    const item = async (name: string, price: number) =>
      (
        await http()
          .post('/api/v1/merchant/menu-items')
          .set('Authorization', merchant.token)
          .send({ categoryId: cat.body.id, name, price })
          .expect(201)
      ).body.id as string;
    menu = {
      kopi: await item('Es kopi susu aren', 16_000),
      roti: await item('Roti bakar cokelat', 16_000),
    };
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    for (const s of sockets) s.close();
    await ctx?.app.close();
  });

  async function customer() {
    const { login } = await registerAndVerify(http, ctx.mail, 'komunikasi');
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
    await fundCustomer(ctx, admin, token, 200_000);
    return { token, id: login.body.user.id as string, addressId: addr.body.id as string };
  }

  async function placeOrder(c: { token: string; addressId: string }): Promise<OrderBody> {
    const body = {
      shopId,
      addressId: c.addressId,
      items: [
        { menuItemId: menu.kopi, qty: 1 },
        { menuItemId: menu.roti, qty: 1 },
      ],
      promoId: null,
    };
    const q = await http()
      .post('/api/v1/pricing/quote')
      .set('Authorization', c.token)
      .send(body)
      .expect(200);
    const r = await http()
      .post('/api/v1/orders')
      .set('Authorization', c.token)
      .set('Idempotency-Key', randomUUID())
      .send({ ...body, expectedTotal: q.body.total })
      .expect(201);
    return r.body as OrderBody;
  }

  const m = (id: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/merchant/orders/${id}/${action}`)
      .set('Authorization', merchant.token)
      .send(body);

  /** Bawa pesanan sampai PICKED_UP (kurir ditugaskan lewat hook dispatch). */
  async function toPickedUp(o: OrderBody) {
    await m(o.id, 'accept', { prepMinutes: 10 }).expect(200);
    await m(o.id, 'start-cooking').expect(200);
    await m(o.id, 'ready').expect(200);
    await ctx.app.get(OrdersService).assignCourier(o.id, courier.userId);
    await m(o.id, 'hand-over').expect(200);
  }

  async function deliver(o: OrderBody) {
    await toPickedUp(o);
    await http()
      .post(`/api/v1/courier/orders/${o.id}/deliver`)
      .set('Authorization', courier.token)
      .expect(200);
  }

  const open = async (token: string) => {
    const s = await connectSocket(base, token);
    sockets.push(s);
    return s;
  };

  describe('chat & notifikasi', () => {
    it('chat pelanggan↔warung & pelanggan↔kurir; push socket; belum dibaca; ditutup setelah selesai', async () => {
      const c = await customer();
      const cs = await open(c.token);
      const o = await placeOrder(c);
      await m(o.id, 'accept', { prepMinutes: 10 }).expect(200);

      // Kurir belum ditugaskan → chat kurir belum bisa
      const early = await http()
        .post('/api/v1/chats')
        .set('Authorization', c.token)
        .send({ type: 'FOOD', jobId: o.id, channel: 'CUSTOMER_COURIER' })
        .expect(409);
      expect(early.body.code).toBe('CHAT_UNAVAILABLE');

      const withShop = await http()
        .post('/api/v1/chats')
        .set('Authorization', c.token)
        .send({ type: 'FOOD', jobId: o.id, channel: 'CUSTOMER_MERCHANT' })
        .expect(200);
      expect(withShop.body).toMatchObject({
        code: o.code,
        counterpart: { role: 'MERCHANT', name: 'Kopi Senja Uji' },
        closed: false,
      });
      // Warung membuka chat yang sama
      const sameThread = await http()
        .post('/api/v1/chats')
        .set('Authorization', merchant.token)
        .send({ type: 'FOOD', jobId: o.id, channel: 'CUSTOMER_MERCHANT' })
        .expect(200);
      expect(sameThread.body.id).toBe(withShop.body.id);
      expect(sameThread.body.counterpart).toMatchObject({ role: 'CUSTOMER', name: 'Pengguna U.' });

      const pushed = nextEvent<{ body: string; mine: boolean }>(cs, 'chat:message');
      await http()
        .post(`/api/v1/chats/${withShop.body.id}/messages`)
        .set('Authorization', merchant.token)
        .send({ body: 'Baik Kak, sudah kami catat.' })
        .expect(201);
      expect(await pushed).toMatchObject({ body: 'Baik Kak, sudah kami catat.', mine: false });

      const list = await http().get('/api/v1/chats').set('Authorization', c.token).expect(200);
      expect((list.body as { id: string }[]).find((t) => t.id === withShop.body.id)).toMatchObject({
        unread: 1,
        lastMessage: 'Baik Kak, sudah kami catat.',
      });
      await http()
        .post(`/api/v1/chats/${withShop.body.id}/read`)
        .set('Authorization', c.token)
        .expect(204);
      const after = await http().get('/api/v1/chats').set('Authorization', c.token).expect(200);
      expect(
        (after.body as { id: string; unread: number }[]).find((t) => t.id === withShop.body.id)
          ?.unread,
      ).toBe(0);

      // Kirim lewat socket
      const ack = await emitAck<{ ok: boolean; message: { mine: boolean } }>(cs, 'chat:send', {
        threadId: withShop.body.id,
        body: 'Tanpa daun bawang ya',
      });
      expect(ack).toMatchObject({ ok: true, message: { mine: true } });
      const msgs = await http()
        .get(`/api/v1/chats/${withShop.body.id}/messages`)
        .set('Authorization', merchant.token)
        .expect(200);
      expect((msgs.body as { body: string }[]).map((x) => x.body)).toEqual([
        'Baik Kak, sudah kami catat.',
        'Tanpa daun bawang ya',
      ]);

      // Orang lain tidak bisa ikut
      const stranger = await customer();
      await http()
        .post('/api/v1/chats')
        .set('Authorization', stranger.token)
        .send({ type: 'FOOD', jobId: o.id, channel: 'CUSTOMER_MERCHANT' })
        .expect(404);
      await http()
        .get(`/api/v1/chats/${withShop.body.id}/messages`)
        .set('Authorization', stranger.token)
        .expect(404);

      await m(o.id, 'start-cooking').expect(200);
      await m(o.id, 'ready').expect(200);
      await ctx.app.get(OrdersService).assignCourier(o.id, courier.userId);
      const withCourier = await http()
        .post('/api/v1/chats')
        .set('Authorization', courier.token)
        .send({ type: 'FOOD', jobId: o.id, channel: 'CUSTOMER_COURIER' })
        .expect(200);
      expect(withCourier.body.counterpart).toMatchObject({ role: 'CUSTOMER' });
      await http()
        .post(`/api/v1/chats/${withCourier.body.id}/messages`)
        .set('Authorization', courier.token)
        .send({ body: 'Atau rumah sebelahnya?' })
        .expect(201);

      await m(o.id, 'hand-over').expect(200);
      await http()
        .post(`/api/v1/courier/orders/${o.id}/deliver`)
        .set('Authorization', courier.token)
        .expect(200);
      await new Promise((r) => setTimeout(r, 300)); // listener event (async)
      const closed = await http()
        .post(`/api/v1/chats/${withCourier.body.id}/messages`)
        .set('Authorization', c.token)
        .send({ body: 'Terima kasih!' })
        .expect(409);
      expect(closed.body.code).toBe('CHAT_CLOSED');
      const final = await http().get('/api/v1/chats').set('Authorization', c.token).expect(200);
      expect((final.body as { closed: boolean }[]).every((t) => t.closed)).toBe(true);

      // Notifikasi in-app per status
      const notif = await http()
        .get('/api/v1/notifications?limit=50')
        .set('Authorization', c.token)
        .expect(200);
      const types = (notif.body.items as { type: string }[]).map((n) => n.type);
      expect(types).toEqual(
        expect.arrayContaining([
          'order.accepted',
          'order.cooking',
          'order.courier_assigned',
          'order.picked_up',
          'order.delivered',
          'wallet.topup_approved',
          'wallet.topup_review',
        ]),
      );
      expect(notif.body.unreadCount).toBeGreaterThan(0);
      const wallet = await http()
        .get('/api/v1/notifications?category=WALLET')
        .set('Authorization', c.token)
        .expect(200);
      expect(
        (wallet.body.items as { category: string }[]).every((n) => n.category === 'WALLET'),
      ).toBe(true);
      await http()
        .post('/api/v1/notifications/read')
        .set('Authorization', c.token)
        .send({})
        .expect(200);
      expect(
        (await http().get('/api/v1/notifications').set('Authorization', c.token)).body.unreadCount,
      ).toBe(0);

      const mn = await http()
        .get('/api/v1/notifications?limit=100')
        .set('Authorization', merchant.token)
        .expect(200);
      expect((mn.body.items as { type: string }[]).map((n) => n.type)).toEqual(
        expect.arrayContaining(['order.new', 'order.settled']),
      );
    });
  });

  describe('ulasan', () => {
    it('ulasan warung (publik) + rating kurir; sekali per pesanan; balasan warung', async () => {
      const c = await customer();
      const pending = await placeOrder(c);
      const notYet = await http()
        .post(`/api/v1/orders/${pending.id}/review`)
        .set('Authorization', c.token)
        .send({ shop: { rating: 5 } })
        .expect(409);
      expect(notYet.body.details.reason).toBe('NOT_DELIVERED');
      await m(pending.id, 'reject', { reason: 'Bahan habis' }).expect(200);

      const o = await placeOrder(c);
      await deliver(o);
      expect(
        (
          await http()
            .get(`/api/v1/orders/${o.id}/review`)
            .set('Authorization', c.token)
            .expect(200)
        ).body,
      ).toMatchObject({
        canReview: true,
        shop: null,
      });
      await http()
        .post(`/api/v1/orders/${o.id}/review`)
        .set('Authorization', c.token)
        .send({ shop: { rating: 5, tags: ['Mahal'] } })
        .expect(400);
      await http()
        .post(`/api/v1/orders/${o.id}/review`)
        .set('Authorization', c.token)
        .send({
          shop: {
            rating: 5,
            tags: ['Enak', 'Porsi pas'],
            comment: 'Kopinya pas, nggak terlalu manis.',
          },
          courier: { rating: 4, tags: ['Ramah'] },
        })
        .expect(201);
      const twice = await http()
        .post(`/api/v1/orders/${o.id}/review`)
        .set('Authorization', c.token)
        .send({ shop: { rating: 1 } })
        .expect(409);
      expect(twice.body.details.reason).toBe('ALREADY_REVIEWED');

      const pub = await http().get(`/api/v1/shops/${shopId}/reviews`).expect(200);
      const mine = (
        pub.body.items as { id: string; customerName: string; itemName: string; comment: string }[]
      )[0];
      expect(mine).toMatchObject({
        customerName: 'Pengguna U.',
        itemName: 'Es kopi susu aren',
        comment: 'Kopinya pas, nggak terlalu manis.',
      });
      expect(pub.body.summary.count).toBeGreaterThanOrEqual(1);

      const reply = await http()
        .post(`/api/v1/merchant/reviews/${mine.id}/reply`)
        .set('Authorization', merchant.token)
        .send({ reply: 'Terima kasih, Kak!' })
        .expect(200);
      expect(reply.body.reply).toBe('Terima kasih, Kak!');
      await http()
        .post(`/api/v1/merchant/reviews/${mine.id}/reply`)
        .set('Authorization', c.token)
        .send({ reply: 'x' })
        .expect(403);

      const tracked = (
        await http().get(`/api/v1/orders/${o.id}`).set('Authorization', c.token).expect(200)
      ).body as OrderBody;
      expect(tracked.courier?.rating).toEqual(expect.any(Number));
      const shop = await prisma().shop.findUniqueOrThrow({ where: { id: shopId } });
      expect(shop.ratingCount).toBeGreaterThanOrEqual(1);
    });
  });

  describe('menu habis (M13)', () => {
    it('hapus item → selisih kembali ke pelanggan, pendapatan warung dihitung ulang', async () => {
      const c = await customer();
      const o = await placeOrder(c);
      const roti = o.items.find((i) => i.name === 'Roti bakar cokelat')!;
      await m(o.id, 'remove-items', { itemIds: [roti.id] }).expect(409); // belum diterima
      await m(o.id, 'accept', { prepMinutes: 10 }).expect(200);
      await m(o.id, 'remove-items', { itemIds: o.items.map((i) => i.id) }).expect(400); // semua → tolak saja

      const before = await balances(ctx, c.token);
      const preview = await m(o.id, 'remove-items', { itemIds: [roti.id], dryRun: true }).expect(
        200,
      );
      expect(preview.body).toMatchObject({ refund: 16_000, merchantEarning: 14_400 });
      expect(await balances(ctx, c.token)).toEqual(before); // pratinjau tidak mengubah apa pun

      await m(o.id, 'start-cooking').expect(200);
      await m(o.id, 'remove-items', { itemIds: [roti.id], note: 'Roti habis' }).expect(200);
      expect(await balances(ctx, c.token)).toEqual({
        available: before.available + 16_000,
        held: before.held - 16_000,
      });
      const view = (
        await http().get(`/api/v1/orders/${o.id}`).set('Authorization', c.token).expect(200)
      ).body as OrderBody;
      expect(view.payment.total).toBe(o.payment.total - 16_000);
      expect(view.items.find((i) => i.id === roti.id)?.removed).toBe(true);
      const md = await http()
        .get(`/api/v1/merchant/orders/${o.id}`)
        .set('Authorization', merchant.token)
        .expect(200);
      expect(md.body).toMatchObject({ merchantEarning: 14_400, commission: 1_600 });

      await m(o.id, 'remove-items', { itemIds: [roti.id] }).expect(400); // sudah dihapus
      await m(o.id, 'ready').expect(200);
      const kopi = o.items.find((i) => i.name === 'Es kopi susu aren')!;
      await m(o.id, 'remove-items', { itemIds: [kopi.id] }).expect(409); // sudah siap

      const n = await http()
        .get('/api/v1/notifications?limit=50')
        .set('Authorization', c.token)
        .expect(200);
      expect((n.body.items as { type: string }[]).map((x) => x.type)).toContain(
        'order.items_removed',
      );
      const hist = await http()
        .get('/api/v1/history?tab=FOOD')
        .set('Authorization', c.token)
        .expect(200);
      expect(
        (hist.body.items as { id: string; subtitle: string }[]).find((x) => x.id === o.id)
          ?.subtitle,
      ).toBe('Makanan · 1 item');
    });
  });

  describe('laporan kendala & keputusan admin (A05)', () => {
    it('AC: refund ≤ nilai item/pesanan; penanggung dipilih admin; saldo mitra kurang → platform', async () => {
      const c = await customer();
      const o = await placeOrder(c);
      await deliver(o);
      const roti = o.items.find((i) => i.name === 'Roti bakar cokelat')!;
      const report = (body: object) =>
        http().post(`/api/v1/orders/${o.id}/report`).set('Authorization', c.token).send(body);

      await report({
        category: 'ITEM_MISSING',
        description: 'Roti bakar cokelat tidak ada di kantong.',
      }).expect(400);
      await report({
        category: 'DAMAGED',
        itemIds: [roti.id],
        description: 'Roti bakar gepeng dan tumpah semua.',
      }).expect(400);
      await report({ category: 'ITEM_MISSING', itemIds: [roti.id], description: 'pendek' }).expect(
        400,
      );
      await report({
        category: 'CANNOT_PROCESS',
        description: 'Kategori warung bukan untuk pelanggan.',
      }).expect(400);
      const t1 = await report({
        category: 'ITEM_MISSING',
        itemIds: [roti.id],
        description: 'Roti bakar cokelat tidak ada di kantong, hanya es kopi.',
      }).expect(201);
      expect(t1.body).toMatchObject({
        code: expect.stringMatching(/^KND-\d+$/),
        requestedRefund: 16_000,
        status: 'OPEN',
      });
      const dup = await report({
        category: 'COURIER_ISSUE',
        description: 'Kurir tidak ramah sama sekali saat antar.',
      }).expect(409);
      expect(dup.body.details.reason).toBe('OPEN_EXISTS');

      const detail = await http()
        .get(`/api/v1/admin/tickets/${t1.body.id}`)
        .set('Authorization', admin)
        .expect(200);
      expect(detail.body).toMatchObject({
        reporter: { role: 'CUSTOMER' },
        refund: { maxRefund: 16_000, alreadyRefunded: 0, suggestedFunder: 'MERCHANT' },
        allowedActions: ['REFUND', 'NO_ACTION'],
      });
      expect(
        (detail.body.job.items as { id: string; reported: boolean }[]).find((i) => i.id === roti.id)
          ?.reported,
      ).toBe(true);

      const over = await http()
        .post(`/api/v1/admin/tickets/${t1.body.id}/resolve`)
        .set('Authorization', admin)
        .send({ action: 'REFUND', amount: 20_000, fundedBy: 'MERCHANT' })
        .expect(400);
      expect(over.body).toMatchObject({
        code: 'REFUND_EXCEEDS_LIMIT',
        details: { maxRefund: 16_000 },
      });
      await http()
        .post(`/api/v1/admin/tickets/${t1.body.id}/resolve`)
        .set('Authorization', admin)
        .send({ action: 'COMPLETE_JOB' })
        .expect(409);

      const cBefore = await balances(ctx, c.token);
      const mBefore = await balances(ctx, merchant.token);
      const done = await http()
        .post(`/api/v1/admin/tickets/${t1.body.id}/resolve`)
        .set('Authorization', admin)
        .send({
          action: 'REFUND',
          amount: 16_000,
          fundedBy: 'MERCHANT',
          internalNote: 'Cek foto kantong',
          message: 'Maaf atas kekurangannya.',
        })
        .expect(200);
      expect(done.body).toMatchObject({
        status: 'RESOLVED',
        resolution: 'REFUND',
        refundAmount: 16_000,
        refundFundedBy: 'MERCHANT',
        platformCovered: 0,
      });
      expect((await balances(ctx, c.token)).available).toBe(cBefore.available + 16_000);
      expect((await balances(ctx, merchant.token)).available).toBe(mBefore.available - 16_000);
      await http()
        .post(`/api/v1/admin/tickets/${t1.body.id}/resolve`)
        .set('Authorization', admin)
        .send({ action: 'NO_ACTION' })
        .expect(409);
      const audit = await prisma().auditLog.findFirst({
        where: { entityId: t1.body.id, action: 'ticket.resolve' },
      });
      expect(audit).not.toBeNull();

      // Laporan kedua (tidak sampai) → batas = total − refund sebelumnya; kurir saldonya kurang → platform
      const t2 = await report({
        category: 'NOT_RECEIVED',
        description: 'Sebagian pesanan tidak pernah saya terima.',
      }).expect(201);
      const d2 = await http()
        .get(`/api/v1/admin/tickets/${t2.body.id}`)
        .set('Authorization', admin)
        .expect(200);
      expect(d2.body.refund).toMatchObject({
        maxRefund: o.payment.total - 16_000,
        alreadyRefunded: 16_000,
        suggestedFunder: 'COURIER',
      });
      // Kosongkan sebagian besar saldo kurir agar sisa refund pasti ditanggung platform.
      const courierBal = (await balances(ctx, courier.token)).available;
      const amount = o.payment.total - 16_000;
      const keep = Math.min(courierBal, amount - 1_000);
      if (courierBal - keep > 0) {
        await http()
          .post('/api/v1/me/bank-accounts')
          .set('Authorization', courier.token)
          .send({ bank: 'BCA', accountNumber: '9988776655' });
        if (courierBal - keep >= 50_000) {
          await http()
            .post('/api/v1/wallet/withdrawals')
            .set('Authorization', courier.token)
            .set('Idempotency-Key', randomUUID())
            .send({ amount: courierBal - keep })
            .expect(201);
        }
      }
      const available = (await balances(ctx, courier.token)).available;
      const r2 = await http()
        .post(`/api/v1/admin/tickets/${t2.body.id}/resolve`)
        .set('Authorization', admin)
        .send({ action: 'REFUND', amount })
        .expect(200);
      expect(r2.body).toMatchObject({
        refundFundedBy: 'COURIER',
        platformCovered: Math.max(0, amount - available),
      });
      expect((await balances(ctx, courier.token)).available).toBe(Math.max(0, available - amount));

      const entry = await prisma().journalEntry.findFirstOrThrow({
        where: { referenceId: t2.body.id, type: 'TICKET_REFUND' },
        include: { lines: true },
      });
      expect(entry.lines.reduce((s, l) => s + l.debit, 0)).toBe(
        entry.lines.reduce((s, l) => s + l.credit, 0),
      );

      // Lewat 7 hari → tidak bisa lapor
      await prisma().order.update({
        where: { id: o.id },
        data: { deliveredAt: new Date(Date.now() - 8 * 86_400_000) },
      });
      const late = await report({
        category: 'QUALITY',
        itemIds: [roti.id],
        description: 'Rotinya basi dan tidak layak makan.',
      }).expect(409);
      expect(late.body.details.reason).toBe('WINDOW_CLOSED');

      const notes = await http()
        .get('/api/v1/notifications?limit=50')
        .set('Authorization', c.token)
        .expect(200);
      expect((notes.body.items as { type: string }[]).map((n) => n.type)).toEqual(
        expect.arrayContaining(['report.submitted', 'report.resolved']),
      );
      await ctx.mail.waitFor(
        (await prisma().user.findUniqueOrThrow({ where: { id: c.id } })).email,
        'ticket.resolved',
      );
      const rec = await http()
        .get('/api/v1/admin/ledger/reconciliation')
        .set('Authorization', admin)
        .expect(200);
      expect(rec.body).toMatchObject({ difference: 0, unbalancedEntries: 0 });
    });

    it('laporan warung → admin batalkan pesanan (dana kembali); laporan kurir prioritas tinggi', async () => {
      const c = await customer();
      const o = await placeOrder(c);
      await m(o.id, 'accept', { prepMinutes: 10 }).expect(200);
      await m(o.id, 'start-cooking').expect(200);
      const t = await http()
        .post(`/api/v1/merchant/orders/${o.id}/report`)
        .set('Authorization', merchant.token)
        .send({ category: 'CANNOT_PROCESS', description: 'Kompor rusak' })
        .expect(201);
      expect(t.body).toMatchObject({ priority: 'HIGH', reporterRole: 'MERCHANT' });
      const before = await balances(ctx, c.token);
      await http()
        .post(`/api/v1/admin/tickets/${t.body.id}/resolve`)
        .set('Authorization', admin)
        .send({ action: 'CANCEL_JOB', message: 'Warung tidak bisa memproses pesanan.' })
        .expect(200);
      const view = (
        await http().get(`/api/v1/orders/${o.id}`).set('Authorization', c.token).expect(200)
      ).body as OrderBody;
      expect(view.status).toBe('CANCELLED_BY_ADMIN');
      expect(await balances(ctx, c.token)).toEqual({
        available: before.available + o.payment.total,
        held: before.held - o.payment.total,
      });

      // Kurir melapor kecelakaan pada pesanan yang sedang dibawanya
      const o2 = await placeOrder(c);
      await toPickedUp(o2);
      const k = await http()
        .post(`/api/v1/courier/orders/${o2.id}/report`)
        .set('Authorization', courier.token)
        .send({ category: 'ACCIDENT', description: 'Ban bocor dan jatuh di Jl. Dago' })
        .expect(201);
      expect(k.body).toMatchObject({ priority: 'HIGH', category: 'ACCIDENT' });
      const kd = await http()
        .get(`/api/v1/admin/tickets/${k.body.id}`)
        .set('Authorization', admin)
        .expect(200);
      expect(kd.body.allowedActions).toEqual(['COMPLETE_JOB', 'CANCEL_JOB', 'NO_ACTION']);
      await http()
        .post(`/api/v1/admin/tickets/${k.body.id}/resolve`)
        .set('Authorization', admin)
        .send({ action: 'COMPLETE_JOB' })
        .expect(200);
      expect((await prisma().order.findUniqueOrThrow({ where: { id: o2.id } })).status).toBe(
        'DELIVERED',
      );

      const mine = await http()
        .get('/api/v1/reports')
        .set('Authorization', courier.token)
        .expect(200);
      expect((mine.body.items as { id: string }[]).map((x) => x.id)).toContain(k.body.id);
      await http().get(`/api/v1/reports/${k.body.id}`).set('Authorization', c.token).expect(404);
    });

    it('PIN terkunci → admin "Selesaikan order": kiriman diterima tanpa PIN, kurir dibayar', async () => {
      const c = await customer();
      const p = await http()
        .post('/api/v1/parcels')
        .set('Authorization', c.token)
        .set('Idempotency-Key', randomUUID())
        .send({
          pickup: { addressId: c.addressId },
          drop: { address: 'Jl. Tujuan No. 1', location: offsetKm(loc, 2) },
          size: 'SMALL',
          weightKg: 1,
          receiverName: 'Raka Aditya',
          receiverPhone: '085712344410',
          goodsType: 'DOCUMENT',
          prohibitedItemsConsent: true,
          expectedTotal: 14_000,
        })
        .expect(201);
      await ctx.app.get(ParcelsService).assignCourier(p.body.id, courier.userId);
      const proofPublicId = await fakeUpload(ctx, () =>
        http()
          .post('/api/v1/uploads/signature')
          .set('Authorization', courier.token)
          .send({ purpose: 'PICKUP_PROOF' }),
      );
      const k = (a: string, body: object = {}) =>
        http()
          .post(`/api/v1/courier/parcels/${p.body.id}/${a}`)
          .set('Authorization', courier.token)
          .send(body);
      await k('pickup', { proofPublicId }).expect(200);
      await k('start-delivery').expect(200);
      const wrong = p.body.pin === '0000' ? '1111' : '0000';
      for (let i = 0; i < 4; i++) await k('deliver', { pin: wrong }).expect(400);
      const locked = await k('deliver', { pin: wrong }).expect(423);
      const ticket = await prisma().supportTicket.findFirstOrThrow({
        where: { code: locked.body.details.ticketCode },
      });
      const before = await balances(ctx, courier.token);
      await http()
        .post(`/api/v1/admin/tickets/${ticket.id}/resolve`)
        .set('Authorization', admin)
        .send({ action: 'COMPLETE_JOB', internalNote: 'Penerima konfirmasi via telepon' })
        .expect(200);
      expect((await prisma().parcel.findUniqueOrThrow({ where: { id: p.body.id } })).status).toBe(
        'DELIVERED',
      );
      expect((await balances(ctx, courier.token)).available).toBe(before.available + 12_600);
    });
  });
});
