import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io-client';
import request from 'supertest';
import { wibParts } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { OrdersService } from '@/modules/orders/orders.service';
import { ParcelsService } from '@/modules/parcels/parcels.service';
import { CourierAvailabilityService } from '@/modules/tracking/courier-availability.service';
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
  fakeUpload,
  offsetKm,
  randomBase,
} from '../utils/partner-helpers';
import { connectSocket, listen, mintAccessToken, nextEvent } from '../utils/socket-helpers';
import { fundCustomer } from '../utils/wallet-helpers';

interface Proof {
  kind: 'PICKUP' | 'DELIVERY';
  url: string;
  at: string | null;
}
interface Step {
  step: string;
  label: string;
  at: string | null;
  place: string | null;
}
interface CourierJob {
  id: string;
  code: string;
  status: string;
  stage: string;
  actions: string[];
  courierEarning: number;
  arrivedAtPickupAt: string | null;
  arrivedAtDropAt: string | null;
  readyAt?: string | null;
  items?: { id: string; removed: boolean }[];
  pickup: { phone?: string | null };
  timeline: Step[];
  proofs: Proof[];
  review: { rating: number; comment: string | null; tags: string[]; customerName: string } | null;
}
interface JobItem {
  type: 'FOOD' | 'PARCEL';
  id: string;
  status: string;
  title: string;
  at: string;
  earning: number;
  rating: number | null;
}

/**
 * Kurir (K01–K04, K12–K13): tahap makanan (tiba → ambil dengan cek item & foto → tiba → serahkan
 * dengan foto), tiba di tujuan kiriman, pekerjaan aktif, riwayat gabungan termasuk yang batal,
 * `job:cancelled`, statistik, online/offline (409 saat ada pekerjaan, offline otomatis,
 * `courier:status`), terima tawaran saat offline.
 */
describe('Kurir: tahap, riwayat, statistik & status (e2e)', () => {
  let ctx: Ctx;
  let socketBase: string;
  let admin: string;
  let adminId: string;
  let merchant: RegisteredPartner;
  let courier: RegisteredPartner;
  let shopId: string;
  let menu: { bakmi: string; esteh: string };
  let base: { lat: number; lng: number };
  let cs: Socket;
  const sockets: Socket[] = [];
  const http = () => request(ctx.app.getHttpServer());
  const prisma = () => ctx.app.get(PrismaService);
  const orders = () => ctx.app.get(OrdersService);
  const parcels = () => ctx.app.get(ParcelsService);
  const presence = () => ctx.app.get(CourierPresenceService);
  const availability = () => ctx.app.get(CourierAvailabilityService);

  /** Segarkan lokasi kurir yang online (sapuan offline otomatis berjalan tiap menit di app e2e). */
  const refreshLocation = async () => {
    if (!(await presence().isOnline(courier.userId))) return false;
    const t = Date.now() - 4_500;
    await presence().update(courier.userId, {
      ...base,
      heading: null,
      speed: null,
      ts: t,
      receivedAt: t,
    });
    return true;
  };
  /** Pastikan online (via API → sesi online dibuka) dengan lokasi segar. */
  const keepAlive = async () => {
    if (!(await refreshLocation())) {
      await setStatus({ online: true, location: base }).expect(200);
    }
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    socketBase = await listen(ctx.app);
    admin = await createAdmin(ctx);
    adminId = JSON.parse(
      Buffer.from(admin.replace('Bearer ', '').split('.')[1], 'base64url').toString(),
    ).sub as string;
    base = randomBase();
    merchant = await activeMerchant(ctx, admin, { name: 'Warung Kurir', location: base });
    courier = await activeCourier(ctx, admin, { name: 'Dodi Kurniawan' });
    shopId = (await http().get('/api/v1/merchant/shop').set('Authorization', merchant.token)).body
      .id as string;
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
    menu = { bakmi: await item('Bakmi ayam', 22_000), esteh: await item('Es teh', 6_000) };
    cs = await connectSocket(socketBase, courier.token);
    sockets.push(cs);
  }, SETUP_TIMEOUT_MS);

  beforeEach(async () => {
    if (ctx) await refreshLocation();
  });

  afterAll(async () => {
    for (const s of sockets) s.close();
    await ctx?.app.close();
  });

  // ───────────── Bantuan ─────────────

  async function customer() {
    const { login } = await registerAndVerify(http, ctx.mail, 'kurirjob');
    const token = `Bearer ${login.body.accessToken as string}`;
    const addr = await http()
      .post('/api/v1/me/addresses')
      .set('Authorization', token)
      .send({
        label: 'Rumah',
        address: 'Jl. Melati No. 12, Sukajadi',
        receiverName: 'Sinta Rahma',
        receiverPhone: '081234567890',
        location: offsetKm(base, 1),
      })
      .expect(201);
    await fundCustomer(ctx, admin, token, 200_000);
    return { token, id: login.body.user.id as string, addressId: addr.body.id as string };
  }

  async function placeOrder(c: { token: string; addressId: string }) {
    const items = [
      { menuItemId: menu.bakmi, qty: 2 },
      { menuItemId: menu.esteh, qty: 1 },
    ];
    const q = await http()
      .post('/api/v1/pricing/quote')
      .set('Authorization', c.token)
      .send({ shopId, addressId: c.addressId, items, promoId: null })
      .expect(200);
    const r = await http()
      .post('/api/v1/orders')
      .set('Authorization', c.token)
      .set('Idempotency-Key', randomUUID())
      .send({ shopId, addressId: c.addressId, items, promoId: null, expectedTotal: q.body.total })
      .expect(201);
    return r.body as { id: string; code: string; items: { id: string }[] };
  }

  /** Pesanan sedang dimasak dengan kurir ditugaskan. */
  async function cookingWithCourier(c: { token: string; addressId: string }) {
    const o = await placeOrder(c);
    await merchantAct(o.id, 'accept', { prepMinutes: 15 }).expect(200);
    await merchantAct(o.id, 'start-cooking').expect(200);
    await orders().assignCourier(o.id, courier.userId);
    return o;
  }

  async function sender() {
    const { login } = await registerAndVerify(http, ctx.mail, 'kurirkirim');
    const token = `Bearer ${login.body.accessToken as string}`;
    await fundCustomer(ctx, admin, token, 100_000);
    return { token, id: login.body.user.id as string };
  }

  async function createParcel(s: { token: string }) {
    const r = await http()
      .post('/api/v1/parcels')
      .set('Authorization', s.token)
      .set('Idempotency-Key', randomUUID())
      .send({
        pickup: { address: 'Jl. Ganesha No. 10, Coblong', location: base },
        drop: { address: 'Jl. Dago No. 1, Coblong', location: offsetKm(base, 6) },
        size: 'MEDIUM',
        weightKg: 2,
        receiverName: 'Raka Aditya',
        receiverPhone: '085712344410',
        goodsType: 'DOCUMENT',
        prohibitedItemsConsent: true,
        expectedTotal: 18_000,
      })
      .expect(201);
    return r.body as { id: string; code: string; pin: string };
  }

  const merchantAct = (id: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/merchant/orders/${id}/${action}`)
      .set('Authorization', merchant.token)
      .send(body);
  const foodAct = (id: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/orders/${id}/${action}`)
      .set('Authorization', courier.token)
      .send(body);
  const parcelAct = (id: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/parcels/${id}/${action}`)
      .set('Authorization', courier.token)
      .send(body);
  const food = async (id: string) =>
    (
      await http()
        .get(`/api/v1/courier/orders/${id}`)
        .set('Authorization', courier.token)
        .expect(200)
    ).body as CourierJob;
  const parcel = async (id: string) =>
    (
      await http()
        .get(`/api/v1/courier/parcels/${id}`)
        .set('Authorization', courier.token)
        .expect(200)
    ).body as CourierJob;
  const proof = (purpose: 'PICKUP_PROOF' | 'DELIVERY_PROOF') =>
    fakeUpload(ctx, () =>
      http()
        .post('/api/v1/uploads/signature')
        .set('Authorization', courier.token)
        .send({ purpose }),
    );
  const setStatus = (body: object) =>
    http().post('/api/v1/courier/status').set('Authorization', courier.token).send(body);

  // ───────────── Test ─────────────

  let deliveredFoodId: string;
  let deliveredFoodCustomer: { token: string; addressId: string };
  let deliveredParcelId: string;
  let cancelledParcelId: string;
  let cancelledFoodId: string;

  it('statistik & pekerjaan aktif kurir baru: semua nol; /jobs hanya untuk mitra aktif', async () => {
    const fresh = await prisma().user.create({
      data: {
        role: 'COURIER',
        status: 'ACTIVE',
        name: 'Kurir Baru',
        email: `e2e-kurir-baru-${randomUUID()}@test.antarin.dev`,
        passwordHash: 'x',
      },
    });
    const token = `Bearer ${await mintAccessToken(ctx.app, fresh)}`;
    const stats = await http().get('/api/v1/courier/stats').set('Authorization', token).expect(200);
    const today = wibParts(new Date()).date;
    expect(stats.body).toEqual({
      today: { earnings: 0, trips: 0, onlineMinutes: 0 },
      week: {
        from: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        to: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        earnings: 0,
        trips: 0,
      },
      rating: { average: null, count: 0 },
      acceptanceRate: null,
      cancellationsToday: 0,
    });
    expect(stats.body.week.from <= today && today <= stats.body.week.to).toBe(true);
    const err = await http()
      .get('/api/v1/courier/jobs/current')
      .set('Authorization', token)
      .expect(403);
    expect(err.body.code).toBe('PARTNER_NOT_APPROVED');
    await http().get('/api/v1/courier/stats').set('Authorization', merchant.token).expect(403);
  });

  it('online: sesi dibuka + courier:status MANUAL; belum ada pekerjaan → current & offers/current JSON null', async () => {
    const ev = nextEvent<{ online: boolean; reason: string }>(cs, 'courier:status');
    await setStatus({ online: true, location: base }).expect(200);
    expect(await ev).toEqual({ online: true, reason: 'MANUAL' });
    expect(
      await prisma().courierOnlineSession.count({
        where: { courierId: courier.userId, endedAt: null },
      }),
    ).toBe(1);

    const cur = await http()
      .get('/api/v1/courier/jobs/current')
      .set('Authorization', courier.token)
      .expect(200);
    expect(cur.headers['content-type']).toMatch(/application\/json/);
    expect(cur.text).toBe('null');
    const offer = await http()
      .get('/api/v1/courier/offers/current')
      .set('Authorization', courier.token)
      .expect(200);
    expect(offer.text).toBe('null');
  });

  it('makanan: tiba di warung → ambil (cek semua item + foto) → tiba di tujuan → serahkan dengan foto', async () => {
    const c = await customer();
    deliveredFoodCustomer = c;
    const o = await placeOrder(c);
    await merchantAct(o.id, 'accept', { prepMinutes: 15 }).expect(200);
    await foodAct(o.id, 'arrived-pickup').expect(404); // belum ditugaskan ke kurir ini
    await merchantAct(o.id, 'start-cooking').expect(200);
    await orders().assignCourier(o.id, courier.userId);
    deliveredFoodId = o.id;

    const cur = await http()
      .get('/api/v1/courier/jobs/current')
      .set('Authorization', courier.token)
      .expect(200);
    expect(cur.body).toEqual({
      type: 'FOOD',
      id: o.id,
      code: o.code,
      status: 'COOKING',
      stage: 'TO_PICKUP',
    });

    let d = await food(o.id);
    expect(d).toMatchObject({
      stage: 'TO_PICKUP',
      actions: ['ARRIVED_PICKUP'],
      arrivedAtPickupAt: null,
      readyAt: null,
      proofs: [],
      review: null,
    });
    expect(d.pickup).toHaveProperty('phone');
    expect(d.timeline[0]).toMatchObject({ step: 'ASSIGNED', label: 'Order diterima' });
    expect(d.timeline[0].at).not.toBeNull();

    await foodAct(o.id, 'arrived-pickup').expect(204);
    await foodAct(o.id, 'arrived-pickup').expect(204); // idempoten
    d = await food(o.id);
    expect(d).toMatchObject({ stage: 'AT_PICKUP', actions: [] });
    expect(d.arrivedAtPickupAt).not.toBeNull();

    const itemIds = (d.items ?? []).filter((i) => !i.removed).map((i) => i.id);
    expect(itemIds).toHaveLength(2);
    const pickupProof = await proof('PICKUP_PROOF');
    const early = await foodAct(o.id, 'pickup', {
      proofPublicId: pickupProof,
      checkedItemIds: itemIds,
    }).expect(409);
    expect(early.body).toMatchObject({
      code: 'ORDER_INVALID_TRANSITION',
      details: { status: 'COOKING' },
    });

    await merchantAct(o.id, 'ready').expect(200);
    d = await food(o.id);
    expect(d.actions).toEqual(['PICK_UP']);
    expect(d.readyAt).not.toBeNull();

    const partial = await foodAct(o.id, 'pickup', {
      proofPublicId: pickupProof,
      checkedItemIds: [itemIds[0]],
    }).expect(400);
    expect(partial.body).toEqual({
      code: 'VALIDATION_ERROR',
      message: expect.any(String),
      details: [
        { field: 'checkedItemIds', messages: ['Cek semua item sebelum mengambil pesanan.'] },
      ],
    });
    await foodAct(o.id, 'pickup', { checkedItemIds: itemIds }).expect(400); // foto wajib
    const wrongPurpose = await proof('DELIVERY_PROOF');
    const bad = await foodAct(o.id, 'pickup', {
      proofPublicId: wrongPurpose,
      checkedItemIds: itemIds,
    }).expect(400);
    expect(bad.body.code).toBe('UPLOAD_INVALID');

    const picked = await foodAct(o.id, 'pickup', {
      proofPublicId: pickupProof,
      checkedItemIds: [...itemIds].reverse(),
    }).expect(200);
    expect(picked.body).toMatchObject({
      status: 'PICKED_UP',
      stage: 'TO_DROP',
      actions: ['ARRIVED_DROP', 'DELIVER'],
      proofs: [{ kind: 'PICKUP', url: expect.any(String), at: expect.any(String) }],
    });
    const row = await prisma().order.findUniqueOrThrow({ where: { id: o.id } });
    expect(row.pickedItemsChecked).toBe(true);
    expect(row.pickupProofAssetId).not.toBeNull();
    // Jalur yang sama dengan "Serahkan ke kurir" warung: jejak & timeline pelanggan.
    const ev = await prisma().orderEvent.findFirstOrThrow({
      where: { orderId: o.id, toStatus: 'PICKED_UP' },
    });
    expect(ev).toMatchObject({ fromStatus: 'READY', actorRole: 'COURIER' });
    const cust = await http().get(`/api/v1/orders/${o.id}`).set('Authorization', c.token);
    expect(cust.body.status).toBe('PICKED_UP');
    await merchantAct(o.id, 'hand-over').expect(409);
    await foodAct(o.id, 'arrived-pickup').expect(409);

    await foodAct(o.id, 'arrived-drop').expect(204);
    await foodAct(o.id, 'arrived-drop').expect(204);
    d = await food(o.id);
    expect(d).toMatchObject({ stage: 'AT_DROP', actions: ['DELIVER'] });

    const deliveryProof = await proof('DELIVERY_PROOF');
    const done = await foodAct(o.id, 'deliver', { proofPublicId: deliveryProof }).expect(200);
    expect(done.body).toMatchObject({ status: 'DELIVERED', stage: 'DONE', actions: [] });
    expect((done.body as CourierJob).proofs.map((p) => p.kind)).toEqual(['PICKUP', 'DELIVERY']);
    expect((done.body as CourierJob).courierEarning).toBeGreaterThan(0);
    expect((done.body as CourierJob).timeline).toEqual([
      { step: 'ASSIGNED', label: 'Order diterima', at: expect.any(String), place: null },
      { step: 'PICKED_UP', label: 'Diambil', at: expect.any(String), place: 'Warung Kurir' },
      {
        step: 'IN_TRANSIT',
        label: 'Dalam perjalanan',
        at: expect.any(String),
        place: 'Jl. Melati No. 12',
      },
      {
        step: 'DELIVERED',
        label: 'Diserahkan',
        at: expect.any(String),
        place: 'Jl. Melati No. 12',
      },
    ]);
    await foodAct(o.id, 'arrived-drop').expect(409);
  });

  it('kompatibel: warung "Serahkan ke kurir" & "Serahkan" tanpa body tetap jalan', async () => {
    const c = await customer();
    const o = await cookingWithCourier(c);
    await merchantAct(o.id, 'ready').expect(200);
    expect((await merchantAct(o.id, 'hand-over').expect(200)).body.status).toBe('PICKED_UP');
    const done = await http()
      .post(`/api/v1/courier/orders/${o.id}/deliver`)
      .set('Authorization', courier.token)
      .expect(200);
    expect(done.body).toMatchObject({ status: 'DELIVERED', proofs: [] });
    const row = await prisma().order.findUniqueOrThrow({ where: { id: o.id } });
    expect(row.pickedItemsChecked).toBe(false);
  });

  it('kiriman: tiba di tujuan (hanya IN_TRANSIT, idempoten) → serahkan PIN + foto opsional', async () => {
    const s = await sender();
    const p = await createParcel(s);
    await parcels().assignCourier(p.id, courier.userId);
    await parcelAct(p.id, 'arrived').expect(204);
    expect((await parcel(p.id)).stage).toBe('AT_PICKUP');
    await parcelAct(p.id, 'pickup', { proofPublicId: await proof('PICKUP_PROOF') }).expect(200);
    const early = await parcelAct(p.id, 'arrived-drop').expect(409);
    expect(early.body).toMatchObject({
      code: 'PARCEL_INVALID_TRANSITION',
      details: { status: 'PICKED_UP' },
    });
    expect((await parcel(p.id)).stage).toBe('TO_DROP');
    await parcelAct(p.id, 'start-delivery').expect(200);
    expect((await parcel(p.id)).actions).toEqual(['ARRIVED_DROP', 'DELIVER']);
    await parcelAct(p.id, 'arrived-drop').expect(204);
    await parcelAct(p.id, 'arrived-drop').expect(204);
    let d = await parcel(p.id);
    expect(d).toMatchObject({ stage: 'AT_DROP', actions: ['DELIVER'] });
    expect(d.arrivedAtDropAt).not.toBeNull();

    // PIN salah: foto tidak terpakai (tetap PENDING), percobaan PIN berkurang seperti biasa.
    const handover = await proof('DELIVERY_PROOF');
    const wrongPin = p.pin === '0000' ? '1111' : '0000';
    await parcelAct(p.id, 'deliver', { pin: wrongPin, proofPublicId: handover }).expect(400);
    expect(
      (await prisma().uploadedAsset.findUniqueOrThrow({ where: { publicId: handover } })).status,
    ).toBe('PENDING');
    const done = await parcelAct(p.id, 'deliver', { pin: p.pin, proofPublicId: handover }).expect(
      200,
    );
    d = done.body as CourierJob;
    expect(d).toMatchObject({ status: 'DELIVERED', stage: 'DONE' });
    expect(d.proofs.map((x) => x.kind)).toEqual(['PICKUP', 'DELIVERY']);
    expect(d.timeline.find((x) => x.step === 'PICKED_UP')?.place).toBe('Jl. Ganesha No. 10');
    expect(d.timeline.find((x) => x.step === 'DELIVERED')?.place).toBe('Jl. Dago No. 1');
    deliveredParcelId = p.id;
  });

  it('offline ditolak selama ada pekerjaan (409 COURIER_HAS_ACTIVE_JOB); dibatalkan → job:cancelled & detail tetap bisa dibuka', async () => {
    const s = await sender();
    const p = await createParcel(s);
    await parcels().assignCourier(p.id, courier.userId);
    await parcelAct(p.id, 'arrived').expect(204);
    cancelledParcelId = p.id;

    const off = await setStatus({ online: false }).expect(409);
    expect(off.body).toEqual({
      code: 'COURIER_HAS_ACTIVE_JOB',
      message: expect.any(String),
      details: { type: 'PARCEL', id: p.id, code: p.code },
    });

    const cancelled = nextEvent<Record<string, unknown>>(cs, 'job:cancelled', (e) => e.id === p.id);
    await http()
      .post(`/api/v1/parcels/${p.id}/cancel`)
      .set('Authorization', s.token)
      .send({ reason: 'OTHER', note: 'Barang belum dikemas' })
      .expect(200);
    expect(await cancelled).toEqual({
      type: 'PARCEL',
      id: p.id,
      code: p.code,
      cancelledBy: 'SENDER',
      reason: 'OTHER',
      note: 'Barang belum dikemas',
      at: expect.any(String),
      stageAtCancel: 'AT_PICKUP',
    });
    const d = await parcel(p.id);
    expect(d).toMatchObject({ status: 'CANCELLED_BY_CUSTOMER', stage: 'CANCELLED', actions: [] });
    expect(d.courierEarning).toBe(0);

    // Makanan dibatalkan admin saat kurir menuju warung.
    const c = await customer();
    const o = await cookingWithCourier(c);
    cancelledFoodId = o.id;
    const foodCancelled = nextEvent<Record<string, unknown>>(
      cs,
      'job:cancelled',
      (e) => e.id === o.id,
    );
    await orders().adminCancel(adminId, o.id, 'Warung kehabisan bahan');
    expect(await foodCancelled).toMatchObject({
      type: 'FOOD',
      cancelledBy: 'ADMIN',
      reason: null,
      note: 'Warung kehabisan bahan',
      stageAtCancel: 'TO_PICKUP',
    });
    const fd = await food(o.id);
    expect(fd).toMatchObject({
      status: 'CANCELLED_BY_ADMIN',
      stage: 'CANCELLED',
      courierEarning: 0,
    });
    expect(fd.timeline.at(-1)).toMatchObject({ step: 'CANCELLED', label: 'Dibatalkan admin' });

    const cur = await http()
      .get('/api/v1/courier/jobs/current')
      .set('Authorization', courier.token)
      .expect(200);
    expect(cur.text).toBe('null');
  });

  it('riwayat gabungan: filter jenis & status, batal Rp0, rating pelanggan, ulasan di detail', async () => {
    await http()
      .post(`/api/v1/orders/${deliveredFoodId}/review`)
      .set('Authorization', deliveredFoodCustomer.token)
      .send({ shop: { rating: 5 }, courier: { rating: 4, tags: ['Ramah', 'Cepat'] } })
      .expect(201);

    const list = async (q: string) =>
      (await http().get(`/api/v1/courier/jobs${q}`).set('Authorization', courier.token).expect(200))
        .body as { items: JobItem[]; meta: { total: number } };

    const all = await list('?limit=100');
    const ids = all.items.map((i) => i.id);
    for (const id of [deliveredFoodId, deliveredParcelId, cancelledParcelId, cancelledFoodId]) {
      expect(ids).toContain(id);
    }
    const sorted = [...all.items].sort((a, b) => b.at.localeCompare(a.at));
    expect(all.items.map((i) => i.at)).toEqual(sorted.map((i) => i.at));

    const foodItem = all.items.find((i) => i.id === deliveredFoodId)!;
    expect(foodItem).toMatchObject({
      type: 'FOOD',
      status: 'DELIVERED',
      statusLabel: 'Selesai',
      title: 'Warung Kurir → Jl. Melati No. 12',
      distanceKm: expect.any(Number),
      rating: 4,
    });
    expect(foodItem.earning).toBeGreaterThan(0);
    expect(all.items.find((i) => i.id === deliveredParcelId)).toMatchObject({
      type: 'PARCEL',
      title: 'Paket ke Jl. Dago No. 1',
      earning: 16_200,
      rating: null,
    });
    expect(all.items.find((i) => i.id === cancelledParcelId)).toMatchObject({
      status: 'CANCELLED_BY_CUSTOMER',
      earning: 0,
    });

    const done = await list('?status=DONE&limit=100');
    expect(done.items.every((i) => i.status === 'DELIVERED')).toBe(true);
    const cancelled = await list('?status=CANCELLED&limit=100');
    expect(cancelled.items.map((i) => i.id).sort()).toEqual(
      [cancelledFoodId, cancelledParcelId].sort(),
    );
    const parcelsOnly = await list('?type=PARCEL&limit=100');
    expect(parcelsOnly.items.every((i) => i.type === 'PARCEL')).toBe(true);
    const page = await list('?limit=1&page=2');
    expect(page.items).toHaveLength(1);
    expect(page.meta.total).toBe(all.meta.total);
    await http()
      .get('/api/v1/courier/jobs?status=ACTIVE')
      .set('Authorization', courier.token)
      .expect(400);

    expect((await food(deliveredFoodId)).review).toEqual({
      rating: 4,
      comment: null,
      tags: ['Ramah', 'Cepat'],
      customerName: 'Pengguna U.',
    });
  });

  it('statistik: pendapatan & trip hari ini/minggu ini, batal hari ini, penerimaan 30 hari, menit online', async () => {
    await keepAlive();
    const now = new Date();
    const midnight = new Date(wibParts(now).midnightMs);
    const [foodSum, parcelSum] = await Promise.all([
      prisma().order.aggregate({
        where: { courierId: courier.userId, status: 'DELIVERED', deliveredAt: { gte: midnight } },
        _sum: { courierEarning: true },
        _count: true,
      }),
      prisma().parcel.aggregate({
        where: { courierId: courier.userId, status: 'DELIVERED', deliveredAt: { gte: midnight } },
        _sum: { courierEarning: true },
        _count: true,
      }),
    ]);
    // Tawaran: 2 diterima, 1 ditolak, 1 kedaluwarsa (dihitung) + 1 batal (tidak dihitung) → 50%.
    const offer = (status: 'ACCEPTED' | 'DECLINED' | 'EXPIRED' | 'CANCELLED') => ({
      jobType: 'PARCEL' as const,
      jobId: `job-${randomUUID()}`,
      jobCode: 'ANT-0',
      courierId: courier.userId,
      status,
      radiusKm: 2,
      distanceMeters: 500,
      offeredAt: new Date(now.getTime() - 3_600_000),
      expiresAt: new Date(now.getTime() - 3_580_000),
    });
    await prisma().dispatchOffer.createMany({
      data: [
        offer('ACCEPTED'),
        offer('ACCEPTED'),
        offer('DECLINED'),
        offer('EXPIRED'),
        offer('CANCELLED'),
      ],
    });
    // Sesi online dimulai 30 menit lalu (tetapi tidak sebelum 00:00 WIB).
    const startedAt = new Date(Math.max(now.getTime() - 30 * 60_000, midnight.getTime()));
    await prisma().courierOnlineSession.updateMany({
      where: { courierId: courier.userId, endedAt: null },
      data: { startedAt },
    });

    const stats = await http()
      .get('/api/v1/courier/stats')
      .set('Authorization', courier.token)
      .expect(200);
    expect(stats.body.today).toMatchObject({
      earnings: (foodSum._sum.courierEarning ?? 0) + (parcelSum._sum.courierEarning ?? 0),
      trips: foodSum._count + parcelSum._count,
    });
    expect(stats.body.today.trips).toBeGreaterThanOrEqual(3);
    expect(stats.body.today.onlineMinutes).toBeGreaterThanOrEqual(
      Math.floor((now.getTime() - startedAt.getTime()) / 60_000),
    );
    expect(stats.body.week.trips).toBeGreaterThanOrEqual(stats.body.today.trips);
    expect(stats.body.week.earnings).toBeGreaterThanOrEqual(stats.body.today.earnings);
    expect(stats.body.rating).toEqual({ average: 4, count: 1 });
    expect(stats.body.acceptanceRate).toBe(50);
    expect(stats.body.cancellationsToday).toBe(2);
  });

  it('offline otomatis: tanpa lokasi 2 menit & tanpa pekerjaan → offline, sesi ditutup, courier:status INACTIVE', async () => {
    await keepAlive();
    const ev = nextEvent<{ online: boolean; reason: string }>(
      cs,
      'courier:status',
      (e) => !e.online,
    );
    const old = Date.now() - 3 * 60_000;
    await presence().update(courier.userId, {
      ...base,
      heading: null,
      speed: null,
      ts: old,
      receivedAt: old,
    });
    // Sapuan terjadwal (tiap menit) bisa saja lebih dulu — hasil akhirnya sama.
    await availability().sweepInactive();
    expect(await ev).toEqual({ online: false, reason: 'INACTIVE' });
    const st = await http()
      .get('/api/v1/courier/status')
      .set('Authorization', courier.token)
      .expect(200);
    expect(st.body.online).toBe(false);
    const last = await prisma().courierOnlineSession.findFirstOrThrow({
      where: { courierId: courier.userId },
      orderBy: { startedAt: 'desc' },
    });
    expect(last).toMatchObject({ endReason: 'INACTIVE', endedAt: new Date(old) });
  });

  it('terima tawaran saat offline → 409 COURIER_OFFLINE; online lagi lalu offline manual → MANUAL', async () => {
    const s = await sender();
    const p = await createParcel(s);
    const offer = await prisma().dispatchOffer.create({
      data: {
        jobType: 'PARCEL',
        jobId: p.id,
        jobCode: p.code,
        courierId: courier.userId,
        radiusKm: 2,
        distanceMeters: 400,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const r = await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set('Authorization', courier.token)
      .expect(409);
    expect(r.body.code).toBe('COURIER_OFFLINE');
    expect(
      (await prisma().dispatchOffer.findUniqueOrThrow({ where: { id: offer.id } })).status,
    ).toBe('OFFERED');
    await http()
      .post(`/api/v1/parcels/${p.id}/cancel`)
      .set('Authorization', s.token)
      .send({ reason: 'COURIER_TOO_LONG' })
      .expect(200);

    await setStatus({ online: true, location: base }).expect(200);
    const ev = nextEvent<{ online: boolean; reason: string }>(
      cs,
      'courier:status',
      (e) => !e.online,
    );
    await setStatus({ online: false }).expect(200);
    expect(await ev).toEqual({ online: false, reason: 'MANUAL' });
    expect(
      await prisma().courierOnlineSession.count({
        where: { courierId: courier.userId, endedAt: null },
      }),
    ).toBe(0);
  });
});
