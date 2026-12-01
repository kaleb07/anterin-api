import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io-client';
import request from 'supertest';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { OrdersService } from '@/modules/orders/orders.service';
import { ParcelsService } from '@/modules/parcels/parcels.service';
import { CourierPresenceService } from '@/modules/tracking/courier-presence.service';
import { registerAndVerify } from '../utils/auth-helpers';
import { createTestApp } from '../utils/create-test-app';
import {
  type Ctx,
  type RegisteredPartner,
  SETUP_TIMEOUT_MS,
  activeCourier,
  activeMerchant,
  createAdmin,
  offsetKm,
  randomBase,
} from '../utils/partner-helpers';
import { collect, connectSocket, emitAck, listen, nextEvent, sleep } from '../utils/socket-helpers';
import { fundCustomer } from '../utils/wallet-helpers';

// Poligon seed Coblong (perkiraan): lng 107.600–107.640, lat -6.900–-6.865 (lihat tracking e2e).
const PICKUP = { lat: -6.884, lng: 107.602 };
const POS = { a: { lat: -6.884, lng: 107.603 }, b: { lat: -6.884, lng: 107.61 } };
const DROP = { lat: -6.875, lng: 107.625 };

interface TicketListItem {
  id: string;
  code: string;
  category: string;
  priority: string;
  status: string;
  title: string;
  reporter: { role: string; name: string } | null;
  subject: { type: string; id: string; code: string };
  slaDueAt: string;
  overdue: boolean;
  createdAt: string;
  escalatedAt: string | null;
}

interface CancelledEvent {
  type: string;
  id: string;
  cancelledBy: string;
  reason: string;
  note: string | null;
  stageAtCancel: string;
}

/**
 * Admin tiket (A05, Fase 12): daftar ringkas + filter, detail dengan kontak & dampak dana,
 * eskalasi, dan keputusan "Ganti kurir" (kurir lama dilepas, dispatch mengulang tanpa dia).
 */
describe('Admin tiket: eskalasi & ganti kurir (e2e)', () => {
  let ctx: Ctx;
  let base: string;
  let admin: string;
  let merchant: RegisteredPartner;
  let a: RegisteredPartner & { phone: string };
  let b: RegisteredPartner & { phone: string };
  let shopId: string;
  let menuItemId: string;
  let loc: { lat: number; lng: number };
  const sockets: Socket[] = [];
  const http = () => request(ctx.app.getHttpServer());
  const prisma = () => ctx.app.get(PrismaService);
  const presence = () => ctx.app.get(CourierPresenceService);

  const open = async (token: string) => {
    const s = await connectSocket(base, token);
    sockets.push(s);
    return s;
  };

  /** Online dengan lokasi segar (lolos throttle) tanpa lewat API status. */
  const online = async (userId: string, pos: { lat: number; lng: number }) => {
    const t = Date.now() - 4_500;
    await presence().goOnline(userId, { ...pos, heading: null, speed: null, ts: t, receivedAt: t });
  };

  /** Tunggu sampai kondisi terpenuhi (efek samping listener berjalan di latar). */
  async function eventually<T>(fn: () => Promise<T>, ok: (v: T) => boolean, timeoutMs = 15_000) {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const v = await fn();
      if (ok(v) || Date.now() > until) return v;
      await sleep(300);
    }
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    base = await listen(ctx.app);
    admin = await createAdmin(ctx);
    loc = randomBase();
    merchant = await activeMerchant(ctx, admin, { name: 'Warung Ganti Kurir', location: loc });
    a = await activeCourier(ctx, admin, { name: 'Agus Lama' });
    b = await activeCourier(ctx, admin, { name: 'Bayu Pengganti' });
    shopId = (await http().get('/api/v1/merchant/shop').set('Authorization', merchant.token)).body
      .id as string;
    const cat = await http()
      .post('/api/v1/merchant/menu-categories')
      .set('Authorization', merchant.token)
      .send({ name: 'Menu' });
    menuItemId = (
      await http()
        .post('/api/v1/merchant/menu-items')
        .set('Authorization', merchant.token)
        .send({ categoryId: cat.body.id, name: 'Nasi goreng', price: 20_000 })
        .expect(201)
    ).body.id as string;
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    for (const s of sockets) s.close();
    await ctx?.app.close();
  });

  async function customer(withAddress = true) {
    const { login } = await registerAndVerify(http, ctx.mail, 'tiketadmin');
    const token = `Bearer ${login.body.accessToken as string}`;
    let addressId = '';
    if (withAddress) {
      addressId = (
        await http()
          .post('/api/v1/me/addresses')
          .set('Authorization', token)
          .send({
            label: 'Rumah',
            address: 'Jl. Melati No. 12',
            receiverName: 'Sinta Rahma',
            receiverPhone: '081234567890',
            location: offsetKm(loc, 1),
          })
          .expect(201)
      ).body.id as string;
    }
    await fundCustomer(ctx, admin, token, 200_000);
    return { token, id: login.body.user.id as string, addressId };
  }

  async function placeOrder(c: { token: string; addressId: string }) {
    const body = { shopId, addressId: c.addressId, items: [{ menuItemId, qty: 1 }], promoId: null };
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
    return r.body as { id: string; code: string; payment: { total: number } };
  }

  const m = (id: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/merchant/orders/${id}/${action}`)
      .set('Authorization', merchant.token)
      .send(body);

  const adminGet = (path: string) =>
    http().get(`/api/v1/admin/tickets${path}`).set('Authorization', admin);
  const adminPost = (path: string, body: object = {}) =>
    http().post(`/api/v1/admin/tickets${path}`).set('Authorization', admin).send(body);

  const listItems = async (query: string) =>
    (await adminGet(`?limit=100&${query}`).expect(200)).body.items as TicketListItem[];

  describe('makanan (READY): daftar, detail, eskalasi, ganti kurir', () => {
    let o: { id: string; code: string; payment: { total: number } };
    let c: { token: string; id: string; addressId: string };
    let ticket: { id: string; code: string };
    let chatId: string;

    it('kurir melapor → daftar ringkas + filter q/prioritas/pelapor/lewat SLA', async () => {
      c = await customer();
      o = await placeOrder(c);
      await m(o.id, 'accept', { prepMinutes: 10 }).expect(200);
      await m(o.id, 'start-cooking').expect(200);
      await m(o.id, 'ready').expect(200);
      await ctx.app.get(OrdersService).assignCourier(o.id, a.userId);

      chatId = (
        await http()
          .post('/api/v1/chats')
          .set('Authorization', a.token)
          .send({ type: 'FOOD', jobId: o.id, channel: 'CUSTOMER_COURIER' })
          .expect(200)
      ).body.id as string;

      const r = await http()
        .post(`/api/v1/courier/orders/${o.id}/report`)
        .set('Authorization', a.token)
        .send({ category: 'VEHICLE_PROBLEM', description: 'Ban motor bocor, tidak bisa jalan' })
        .expect(201);
      ticket = { id: r.body.id as string, code: r.body.code as string };
      expect(r.body).toMatchObject({ priority: 'NORMAL', status: 'OPEN' });

      const byCode = await listItems(`q=${ticket.code}`);
      const item = byCode.find((t) => t.id === ticket.id);
      expect(item).toEqual({
        id: ticket.id,
        code: ticket.code,
        category: 'VEHICLE_PROBLEM',
        priority: 'NORMAL',
        status: 'OPEN',
        title: expect.any(String) as string,
        reporter: { role: 'COURIER', name: expect.stringMatching(/^Agus/) as string },
        subject: { type: 'FOOD', id: o.id, code: o.code },
        slaDueAt: expect.any(String) as string,
        overdue: false,
        createdAt: expect.any(String) as string,
        escalatedAt: null,
      });
      expect(item).not.toHaveProperty('reporterId');

      // Kode pesanan & nama pelapor (case-insensitive) juga cocok
      expect((await listItems(`q=${o.code.toLowerCase()}`)).map((t) => t.id)).toContain(ticket.id);
      expect((await listItems('q=agus%20lama')).map((t) => t.id)).toContain(ticket.id);
      // Filter lain mempersempit
      const ids = async (q: string) => (await listItems(q)).map((t) => t.id);
      expect(await ids(`q=${o.code}&reporterRole=COURIER&priority=NORMAL`)).toContain(ticket.id);
      expect(await ids(`q=${o.code}&reporterRole=CUSTOMER`)).not.toContain(ticket.id);
      expect(await ids(`q=${o.code}&priority=HIGH`)).not.toContain(ticket.id);
      expect(await ids(`q=${o.code}&overdue=true`)).not.toContain(ticket.id);
      expect(await ids(`q=${o.code}&overdue=false`)).toContain(ticket.id);
      // Kutip & titik koma tetap nilai biasa (kueri terparameter) — tidak error
      await adminGet(`?q=${encodeURIComponent("x'; DROP TABLE support_tickets; --")}`).expect(200);

      // Lewat SLA
      await prisma().supportTicket.update({
        where: { id: ticket.id },
        data: { slaDueAt: new Date(Date.now() - 60_000) },
      });
      const overdue = (await listItems(`q=${o.code}&overdue=true`)).find((t) => t.id === ticket.id);
      expect(overdue).toMatchObject({ overdue: true });

      await adminGet('?overdue=maybe').expect(400);
      await adminGet('?priority=URGENT').expect(400);
      await adminGet('?reporterRole=ADMIN').expect(400);
      await adminGet(`?q=${'x'.repeat(101)}`).expect(400);
      await http().get('/api/v1/admin/tickets').set('Authorization', a.token).expect(403);
    });

    it('detail: kontak lengkap, aksi "Ganti kurir" + dampak dana', async () => {
      const d = await adminGet(`/${ticket.id}`).expect(200);
      expect(d.body).toMatchObject({
        id: ticket.id,
        status: 'OPEN',
        overdue: true,
        escalatedAt: null,
        escalationNote: null,
        allowedActions: ['REASSIGN_COURIER', 'CANCEL_JOB', 'NO_ACTION'],
        impact: { REASSIGN_COURIER: {}, CANCEL_JOB: { refundToCustomer: o.payment.total } },
        contacts: {
          customer: {
            id: c.id,
            name: 'Pengguna Uji',
            phone: expect.stringMatching(/^\+62812\d+$/) as string,
          },
          courier: { id: a.userId, name: 'Agus Lama', phone: `+62${a.phone.slice(1)}` },
          merchant: {
            id: merchant.userId,
            name: 'Warung Ganti Kurir',
            phone: expect.stringMatching(/^\+628\d+$/) as string,
          },
        },
      });
      expect(Object.keys(d.body.impact as object).sort()).toEqual([
        'CANCEL_JOB',
        'REASSIGN_COURIER',
      ]);
    });

    it('eskalasi: validasi catatan; IN_PROGRESS + HIGH + SLA 30 menit + audit; respons detail', async () => {
      await adminPost(`/${ticket.id}/escalate`, { note: '   ' }).expect(400);
      await adminPost(`/${ticket.id}/escalate`, { note: 'x'.repeat(301) }).expect(400);
      await http()
        .post(`/api/v1/admin/tickets/${ticket.id}/escalate`)
        .set('Authorization', a.token)
        .send({})
        .expect(403);

      const before = Date.now();
      const e = await adminPost(`/${ticket.id}/escalate`, { note: 'Kurir minta diganti' }).expect(
        200,
      );
      expect(e.body).toMatchObject({
        id: ticket.id,
        status: 'IN_PROGRESS',
        priority: 'HIGH',
        overdue: false,
        escalationNote: 'Kurir minta diganti',
        escalatedAt: expect.any(String) as string,
        allowedActions: ['REASSIGN_COURIER', 'CANCEL_JOB', 'NO_ACTION'],
        contacts: { courier: { id: a.userId } },
      });
      const sla = new Date(e.body.slaDueAt as string).getTime();
      expect(sla).toBeGreaterThanOrEqual(before + 30 * 60_000 - 5_000);
      expect(sla).toBeLessThanOrEqual(Date.now() + 30 * 60_000 + 5_000);

      const audit = await prisma().auditLog.findFirst({
        where: { entityId: ticket.id, action: 'ticket.escalate' },
      });
      expect(audit).not.toBeNull();
      const listed = (await listItems(`q=${ticket.code}&priority=HIGH&status=IN_PROGRESS`)).find(
        (t) => t.id === ticket.id,
      );
      expect(listed?.escalatedAt).toBe(e.body.escalatedAt);
      // Eskalasi ulang dari IN_PROGRESS boleh
      await adminPost(`/${ticket.id}/escalate`, { note: 'Masih menunggu' }).expect(200);
    });

    it('ganti kurir: kurir lama job:cancelled + notifikasi + kehilangan chat; pelanggan dapat status', async () => {
      const as = await open(a.token);
      const cs = await open(c.token);
      expect(
        await emitAck<{ ok: boolean }>(cs, 'subscribe', { type: 'FOOD', id: o.id }),
      ).toMatchObject({ ok: true });
      const cancelled = nextEvent<CancelledEvent>(as, 'job:cancelled', (p) => p.id === o.id);
      const status = nextEvent<{ status: string; courierUnassigned?: boolean }>(
        cs,
        'status',
        (p) => p.courierUnassigned === true,
      );

      const r = await adminPost(`/${ticket.id}/resolve`, {
        action: 'REASSIGN_COURIER',
        message: 'Kami carikan kurir lain, semoga lekas beres.',
        internalNote: 'Ban bocor',
      }).expect(200);
      // Respons = detail view
      expect(r.body).toMatchObject({
        id: ticket.id,
        status: 'RESOLVED',
        resolution: 'REASSIGN_COURIER',
        allowedActions: [],
        impact: {},
        contacts: { courier: null },
        job: { id: o.id, status: 'READY', courier: null },
      });

      expect(await cancelled).toMatchObject({
        type: 'FOOD',
        id: o.id,
        cancelledBy: 'ADMIN',
        reason: 'REASSIGNED',
        // Kurir lama sendiri pelapornya → pesan keputusan diteruskan
        note: 'Kami carikan kurir lain, semoga lekas beres.',
        stageAtCancel: 'TO_PICKUP',
      });
      expect(await status).toMatchObject({ status: 'READY', courierUnassigned: true });

      const row = await prisma().order.findUniqueOrThrow({ where: { id: o.id } });
      expect(row).toMatchObject({ status: 'READY', courierId: null, courierAssignedAt: null });
      const trail = await prisma().orderEvent.findFirst({
        where: { orderId: o.id, note: `COURIER_UNASSIGNED:${a.userId}` },
      });
      expect(trail).toMatchObject({ actorRole: 'ADMIN', fromStatus: 'READY', toStatus: 'READY' });
      const audit = await prisma().auditLog.findFirstOrThrow({
        where: { entityId: ticket.id, action: 'ticket.resolve' },
      });
      expect(audit.after).toMatchObject({
        resolution: 'REASSIGN_COURIER',
        previousCourierId: a.userId,
      });

      // Kurir lama: tidak lagi punya akses chat & pekerjaan
      await http()
        .get(`/api/v1/chats/${chatId}/messages`)
        .set('Authorization', a.token)
        .expect(404);
      const chats = await http().get('/api/v1/chats').set('Authorization', a.token).expect(200);
      expect((chats.body as { id: string }[]).map((t) => t.id)).not.toContain(chatId);
      await http().get(`/api/v1/courier/orders/${o.id}`).set('Authorization', a.token).expect(404);
      // Pelanggan: chat kurir menunggu kurir baru
      const wait = await http()
        .post(`/api/v1/chats/${chatId}/messages`)
        .set('Authorization', c.token)
        .send({ body: 'Halo?' })
        .expect(409);
      expect(wait.body.code).toBe('CHAT_UNAVAILABLE');

      const notes = await eventually(
        async () =>
          (
            await http()
              .get('/api/v1/notifications?limit=50')
              .set('Authorization', a.token)
              .expect(200)
          ).body.items as { type: string; data: { id: string } }[],
        (items) => items.some((n) => n.type === 'job.reassigned' && n.data.id === o.id),
      );
      expect(notes.some((n) => n.type === 'job.reassigned' && n.data.id === o.id)).toBe(true);

      // Tiket selesai: eskalasi & keputusan ulang ditolak
      const esc = await adminPost(`/${ticket.id}/escalate`, {}).expect(409);
      expect(esc.body.code).toBe('TICKET_INVALID_STATE');
      await adminPost(`/${ticket.id}/resolve`, { action: 'NO_ACTION' }).expect(409);
    });

    it('kurir baru ditugaskan → chat dipindah; kurir lama tetap tanpa akses', async () => {
      await ctx.app.get(OrdersService).assignCourier(o.id, b.userId);
      const chat = await eventually(
        () => prisma().chatThread.findUniqueOrThrow({ where: { id: chatId } }),
        (t) => t.partnerId === b.userId,
      );
      expect(chat.partnerId).toBe(b.userId);
      await http()
        .post(`/api/v1/chats/${chatId}/messages`)
        .set('Authorization', c.token)
        .send({ body: 'Halo kurir baru' })
        .expect(201);
      await http()
        .get(`/api/v1/chats/${chatId}/messages`)
        .set('Authorization', b.token)
        .expect(200);
      await http()
        .get(`/api/v1/chats/${chatId}/messages`)
        .set('Authorization', a.token)
        .expect(404);
    });

    it('sudah diambil kurir → "Ganti kurir" tidak tersedia (409 TICKET_INVALID_STATE)', async () => {
      await m(o.id, 'hand-over').expect(200);
      const r = await http()
        .post(`/api/v1/courier/orders/${o.id}/report`)
        .set('Authorization', b.token)
        .send({ category: 'COURIER_OTHER', description: 'Jalan ditutup, putar balik' })
        .expect(201);
      const d = await adminGet(`/${r.body.id as string}`).expect(200);
      expect(d.body.allowedActions).toEqual(['COMPLETE_JOB', 'CANCEL_JOB', 'NO_ACTION']);
      expect(d.body.impact).toMatchObject({
        COMPLETE_JOB: {
          merchant: expect.any(Number) as number,
          courier: expect.any(Number) as number,
          commission: expect.any(Number) as number,
        },
        CANCEL_JOB: { refundToCustomer: o.payment.total },
      });
      expect(d.body.impact).not.toHaveProperty('REASSIGN_COURIER');
      const err = await adminPost(`/${r.body.id as string}/resolve`, {
        action: 'REASSIGN_COURIER',
      }).expect(409);
      expect(err.body.code).toBe('TICKET_INVALID_STATE');
      expect((await adminGet(`/${r.body.id as string}`).expect(200)).body.status).toBe('OPEN');

      // "Selesaikan order" → kurir B bebas lagi (dipakai di test kiriman berikutnya).
      await adminPost(`/${r.body.id as string}/resolve`, { action: 'COMPLETE_JOB' }).expect(200);
      expect((await prisma().order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe(
        'DELIVERED',
      );
    });
  });

  describe('kiriman (ASSIGNED): ganti kurir → mencari lagi tanpa kurir lama', () => {
    it('kembali SEARCHING_COURIER dengan batas baru; tawaran ke kurir lain walau kurir lama lebih dekat', async () => {
      const s = await customer(false);
      const created = await http()
        .post('/api/v1/parcels')
        .set('Authorization', s.token)
        .set('Idempotency-Key', randomUUID())
        .send({
          pickup: { address: 'Jl. Ganesha No. 10, Coblong', location: PICKUP },
          drop: { address: 'Jl. Dago No. 1, Coblong', location: DROP },
          size: 'MEDIUM',
          weightKg: 2,
          receiverName: 'Raka Aditya',
          receiverPhone: '085712344410',
          goodsType: 'DOCUMENT',
          prohibitedItemsConsent: true,
          expectedTotal: 18_000,
        })
        .expect(201);
      const parcelId = created.body.id as string;
      await ctx.app.get(ParcelsService).assignCourier(parcelId, a.userId);
      const assigned = await prisma().parcel.findUniqueOrThrow({ where: { id: parcelId } });

      const report = await http()
        .post(`/api/v1/courier/parcels/${parcelId}/report`)
        .set('Authorization', a.token)
        .send({ category: 'VEHICLE_PROBLEM', description: 'Motor mogok di jalan' })
        .expect(201);
      const d = await adminGet(`/${report.body.id as string}`).expect(200);
      expect(d.body).toMatchObject({
        allowedActions: ['REASSIGN_COURIER', 'CANCEL_JOB', 'NO_ACTION'],
        impact: { REASSIGN_COURIER: {}, CANCEL_JOB: { refundToCustomer: assigned.total } },
        contacts: { courier: { id: a.userId }, merchant: null },
      });

      // Kurir lama paling dekat ke titik jemput; keduanya online & di wilayah kerja.
      await online(a.userId, POS.a);
      await online(b.userId, POS.b);
      const as = await open(a.token);
      const bs = await open(b.token);
      const ss = await open(s.token);
      expect(
        await emitAck<{ ok: boolean }>(ss, 'subscribe', { type: 'PARCEL', id: parcelId }),
      ).toMatchObject({ ok: true });
      const offersToA = collect<{ jobId: string }>(as, 'offer');
      const offerB = nextEvent<{ jobId: string; offerId: string }>(
        bs,
        'offer',
        (p) => p.jobId === parcelId,
        30_000,
      );
      const cancelled = nextEvent<CancelledEvent>(as, 'job:cancelled', (p) => p.id === parcelId);
      const status = nextEvent<{ status: string; courierUnassigned?: boolean }>(
        ss,
        'status',
        (p) => p.courierUnassigned === true,
      );

      const resolvedAt = Date.now();
      const r = await adminPost(`/${report.body.id as string}/resolve`, {
        action: 'REASSIGN_COURIER',
      }).expect(200);
      expect(r.body).toMatchObject({
        status: 'RESOLVED',
        resolution: 'REASSIGN_COURIER',
        job: { status: 'SEARCHING_COURIER', courier: null },
      });
      expect(await cancelled).toMatchObject({
        type: 'PARCEL',
        cancelledBy: 'ADMIN',
        reason: 'REASSIGNED',
        note: null, // tanpa pesan keputusan
      });
      expect(await status).toMatchObject({ status: 'SEARCHING_COURIER', courierUnassigned: true });

      const p = await prisma().parcel.findUniqueOrThrow({ where: { id: parcelId } });
      expect(p).toMatchObject({ status: 'SEARCHING_COURIER', courierId: null, assignedAt: null });
      // Batas pencarian baru dihitung dari saat kurir dilepas (bukan sisa batas lama).
      expect(p.searchDeadline.getTime()).toBeGreaterThan(resolvedAt);
      expect(p.searchDeadline.getTime()).toBeGreaterThanOrEqual(assigned.searchDeadline.getTime());

      const ob = await offerB;
      expect(ob.jobId).toBe(parcelId);
      expect(offersToA.filter((x) => x.jobId === parcelId)).toEqual([]);
      const offers = await prisma().dispatchOffer.findMany({
        where: { jobType: 'PARCEL', jobId: parcelId },
      });
      expect(offers.map((x) => x.courierId)).not.toContain(a.userId);

      // Kurir lama tidak bisa lagi melapor/mengakses kiriman ini
      await http()
        .get(`/api/v1/courier/parcels/${parcelId}`)
        .set('Authorization', a.token)
        .expect(404);
      // Bersihkan: tolak tawaran agar tidak menggantung
      await http()
        .post(`/api/v1/courier/offers/${ob.offerId}/decline`)
        .set('Authorization', b.token)
        .expect(204);
    });
  });
});
