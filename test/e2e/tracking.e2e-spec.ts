import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { Socket } from 'socket.io-client';
import request from 'supertest';
import { MapsService } from '@/infrastructure/maps/maps.service';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';
import { DispatchService } from '@/modules/dispatch/dispatch.service';
import { CourierPresenceService } from '@/modules/tracking/courier-presence.service';
import { TrackingService } from '@/modules/tracking/tracking.service';
import { registerAndVerify } from '../utils/auth-helpers';
import { createTestApp } from '../utils/create-test-app';
import {
  activeCourier,
  activeMerchant,
  createAdmin,
  type Ctx,
  menuCategoryId,
  type RegisteredPartner,
  SETUP_TIMEOUT_MS,
} from '../utils/partner-helpers';
import {
  collect,
  connectSocket,
  emitAck,
  listen,
  mintAccessToken,
  nextEvent,
  sleep,
} from '../utils/socket-helpers';
import { fundCustomer } from '../utils/wallet-helpers';

// Poligon seed (perkiraan): Coblong lng 107.600–107.640, Sukajadi 107.570–107.600, lat -6.900–-6.865.
const PICKUP = { lat: -6.884, lng: 107.602 }; // Coblong, dekat batas Sukajadi
const POS = {
  // Paling dekat ke titik jemput tapi di Sukajadi → di luar wilayah kerjanya (Coblong).
  outside: { lat: -6.884, lng: 107.5995 },
  a: { lat: -6.884, lng: 107.605 },
  b: { lat: -6.884, lng: 107.61 },
};
const DROP = { lat: -6.875, lng: 107.625 };

interface Offer {
  offerId: string;
  type: string;
  jobId: string;
  code: string;
  earning: number;
  pickup: { distanceMeters: number; location: { lat: number; lng: number } };
  drop: { location: { lat: number; lng: number } };
  items?: { name: string; qty: number }[];
  parcel?: { size: string; sizeLabel: string; weightKg: number; goodsType: string };
}

describe('Dispatch & live tracking (e2e)', () => {
  let ctx: Ctx;
  let base: string;
  let admin: string;
  let a: RegisteredPartner;
  let b: RegisteredPartner;
  let c: RegisteredPartner;
  let merchant: RegisteredPartner;
  const sockets: Socket[] = [];
  let sa: Socket;
  let sb: Socket;
  let sc: Socket;
  const http = () => request(ctx.app.getHttpServer());
  const prisma = () => ctx.app.get(PrismaService);
  const dispatch = () => ctx.app.get(DispatchService);
  const tracking = () => ctx.app.get(TrackingService);
  const presence = () => ctx.app.get(CourierPresenceService);

  const open = async (token?: string) => {
    const s = await connectSocket(base, token);
    sockets.push(s);
    return s;
  };

  /**
   * Heartbeat kurir (TTL 30 dtk) tetap segar selama test; waktu terima dimundurkan agar lolos
   * throttle. Status online ikut dipasang ulang: sapuan offline otomatis (tiap menit, tanpa lokasi
   * 2 menit) bisa berjalan di sela test yang lama di Neon jarak jauh.
   */
  const keepAlive = async () => {
    const t = Date.now() - 4_500;
    for (const [k, pos] of [
      [a, POS.a],
      [b, POS.b],
      [c, POS.outside],
    ] as const) {
      const last = await presence().last(k.userId);
      const at = last ? { lat: last.lat, lng: last.lng } : pos;
      await presence().goOnline(k.userId, {
        ...at,
        heading: null,
        speed: null,
        ts: t,
        receivedAt: t,
      });
    }
  };

  const goOnline = (token: string, location: { lat: number; lng: number }) =>
    http()
      .post('/api/v1/courier/status')
      .set('Authorization', token)
      .send({ online: true, location });

  async function sender() {
    const { login } = await registerAndVerify(http, ctx.mail, 'lacak');
    const token = `Bearer ${login.body.accessToken as string}`;
    await fundCustomer(ctx, admin, token, 200_000);
    return { token, id: login.body.user.id as string };
  }

  const createParcel = (token: string) =>
    http()
      .post('/api/v1/parcels')
      .set('Authorization', token)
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

  beforeAll(async () => {
    ctx = await createTestApp();
    base = await listen(ctx.app);
    admin = await createAdmin(ctx);
    [a, b, c] = [
      await activeCourier(ctx, admin, { name: 'Andi Pratama' }),
      await activeCourier(ctx, admin, { name: 'Budi Santoso' }),
      await activeCourier(ctx, admin, { name: 'Cahya Luar' }),
    ];
    merchant = await activeMerchant(ctx, admin, { location: { lat: -6.89, lng: 107.62 } });
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    for (const s of sockets) s.close();
    await ctx?.app.close();
  });

  describe('area & status kurir', () => {
    it('GET /areas/check: di dalam area, area nonaktif, di luar area, layanan tidak tersedia', async () => {
      const check = (q: string) => http().get(`/api/v1/areas/check?${q}`).expect(200);
      expect((await check('lat=-6.8915&lng=107.6107')).body).toMatchObject({
        available: true,
        reason: null,
        area: { name: 'Coblong', city: 'Bandung' },
        services: { food: true, parcel: true },
      });
      expect((await check('lat=-6.93&lng=107.77')).body).toMatchObject({
        available: false,
        reason: 'INACTIVE',
        area: { name: 'Jatinangor' },
      });
      expect((await check('lat=-7.5&lng=110.4')).body).toMatchObject({
        available: false,
        reason: 'OUTSIDE',
        area: null,
      });
      expect((await check('lat=-6.85&lng=107.6&service=parcel')).body).toMatchObject({
        available: false,
        reason: 'SERVICE_UNAVAILABLE',
        area: { name: 'Cidadap' },
        services: { food: true, parcel: false },
      });
      await http().get('/api/v1/areas/check?lat=abc&lng=1').expect(400);
    });

    it('online/offline: di dalam vs di luar wilayah kerja; lokasi terlalu cepat ditolak', async () => {
      await http()
        .post('/api/v1/courier/status')
        .set('Authorization', a.token)
        .send({ online: true })
        .expect(400);
      const ra = await goOnline(a.token, POS.a).expect(200);
      expect(ra.body).toEqual({ online: true, insideWorkArea: true, workAreas: ['Coblong'] });
      const rc = await goOnline(c.token, POS.outside).expect(200);
      expect(rc.body).toMatchObject({ online: true, insideWorkArea: false, workAreas: [] });
      await goOnline(b.token, POS.b).expect(200);

      const st = await http()
        .get('/api/v1/courier/status')
        .set('Authorization', a.token)
        .expect(200);
      expect(st.body).toMatchObject({ online: true, insideWorkArea: true });

      const fast = await http()
        .post('/api/v1/courier/location')
        .set('Authorization', a.token)
        .send(POS.a)
        .expect(409);
      expect(fast.body).toMatchObject({
        code: 'LOCATION_REJECTED',
        details: { reason: 'TOO_FREQUENT' },
      });
      await http().get('/api/v1/courier/status').set('Authorization', merchant.token).expect(403);
    });

    it('socket: tanpa token ditolak saat handshake', async () => {
      await expect(connectSocket(base)).rejects.toThrow('TOKEN_INVALID');
      await expect(connectSocket(base, 'Bearer bukan.token.sah')).rejects.toThrow('TOKEN_INVALID');
    });
  });

  describe('dispatch kiriman', () => {
    let parcelId: string;
    let s: { token: string; id: string };
    let senderSocket: Socket;

    it('rebutan: semua kurir ≤ 2 km di wilayah kerjanya ditawari sekaligus; tolak tidak memulai ulang; terima → ditugaskan, tawaran lain ditutup', async () => {
      s = await sender();
      [sa, sb, sc] = [await open(a.token), await open(b.token), await open(c.token)];
      await keepAlive();
      senderSocket = await open(s.token);
      const offersToC = collect<Offer>(sc, 'offer');

      const offerA = nextEvent<Offer>(sa, 'offer');
      const offerB = nextEvent<Offer>(sb, 'offer');
      const created = await createParcel(s.token);
      parcelId = created.body.id as string;

      // Pengirim berlangganan room kiriman
      const ack = await emitAck<{ ok: boolean }>(senderSocket, 'subscribe', {
        type: 'PARCEL',
        id: parcelId,
      });
      expect(ack.ok).toBe(true);
      const stranger = await open(merchant.token);
      expect(await emitAck(stranger, 'subscribe', { type: 'PARCEL', id: parcelId })).toEqual({
        ok: false,
        reason: 'NOT_FOUND',
      });

      const oa = await offerA;
      expect(oa).toMatchObject({
        type: 'PARCEL',
        jobId: parcelId,
        code: created.body.code,
        earning: 16_200,
      });
      expect(oa.pickup.distanceMeters).toBeGreaterThan(200);
      // Tambahan kartu tawaran: titik peta & info paket (makanan: menu).
      expect(oa).toMatchObject({
        pickup: { location: PICKUP },
        drop: { location: DROP },
        parcel: { size: 'MEDIUM', sizeLabel: 'Sedang', weightKg: 2, goodsType: 'DOCUMENT' },
      });
      expect(oa).not.toHaveProperty('items');
      // Gelombang 1 (≤ 2 km): B juga ditawari pada saat yang sama.
      const ob = await offerB;
      expect(ob.jobId).toBe(parcelId);
      const list = await http()
        .get('/api/v1/courier/offers')
        .set('Authorization', a.token)
        .expect(200);
      expect((list.body as Offer[]).map((o) => o.offerId)).toEqual([oa.offerId]);
      const current = await http()
        .get('/api/v1/courier/offers/current')
        .set('Authorization', a.token)
        .expect(200);
      expect(current.body.offerId).toBe(oa.offerId);

      // Kurir lain tidak bisa menjawab tawaran milik A
      await http()
        .post(`/api/v1/courier/offers/${oa.offerId}/accept`)
        .set('Authorization', b.token)
        .expect(404);

      // A menolak: B masih memegang tawaran → tidak ada gelombang baru.
      await http()
        .post(`/api/v1/courier/offers/${oa.offerId}/decline`)
        .set('Authorization', a.token)
        .expect(204);
      expect(
        await prisma().dispatchOffer.count({ where: { jobId: parcelId, status: 'OFFERED' } }),
      ).toBe(1);

      const statusEvent = nextEvent<{ status: string; courierAssigned: boolean }>(
        senderSocket,
        'status',
        (e) => e.courierAssigned,
      );
      const assignedEvent = nextEvent(sb, 'job:assigned');
      const acc = await http()
        .post(`/api/v1/courier/offers/${ob.offerId}/accept`)
        .set('Authorization', b.token)
        .expect(200);
      expect(acc.body).toEqual({ type: 'PARCEL', id: parcelId, code: created.body.code });
      expect(await statusEvent).toMatchObject({ status: 'ASSIGNED', courierAssigned: true });
      await assignedEvent;

      const parcel = await prisma().parcel.findUniqueOrThrow({ where: { id: parcelId } });
      expect(parcel).toMatchObject({ status: 'ASSIGNED', courierId: b.userId });
      const offers = await prisma().dispatchOffer.findMany({
        where: { jobId: parcelId },
        orderBy: { status: 'asc' },
      });
      expect(offers.map((o) => [o.courierId, o.status, o.wave])).toEqual([
        [b.userId, 'ACCEPTED', 1],
        [a.userId, 'DECLINED', 1],
      ]);
      expect(offersToC).toEqual([]); // di luar wilayah kerja → tidak pernah ditawari
      await http()
        .post(`/api/v1/courier/offers/${ob.offerId}/accept`)
        .set('Authorization', b.token)
        .expect(409);
    });

    it('lokasi kurir disiarkan ke room; throttle 4 dtk; lompatan tidak wajar ditolak; jejak & ETA', async () => {
      // Lewati batas 4 dtk sejak lokasi terakhir B.
      const last = await presence().last(b.userId);
      await sleep(Math.max(0, 4_100 - (Date.now() - last!.receivedAt)));

      const loc = nextEvent<{ lat: number; courierId: string }>(senderSocket, 'location');
      const eta = nextEvent<{ target: string; minutes: number }>(senderSocket, 'eta');
      const moved = { lat: -6.8842, lng: 107.6085, heading: 270, speed: 8, ts: Date.now() };
      const ack = await emitAck<{ ok: boolean; jobs: number }>(sb, 'location:update', moved);
      expect(ack).toMatchObject({ ok: true, jobs: 1 });
      expect(await loc).toMatchObject({ lat: moved.lat, courierId: b.userId });
      // Tanpa GOOGLE_MAPS_SERVER_KEY (test) → estimasi tanpa geometri.
      expect(await eta).toMatchObject({
        target: 'PICKUP',
        minutes: expect.any(Number),
        polyline: null,
      });

      expect(await emitAck(sb, 'location:update', moved)).toEqual({
        ok: false,
        reason: 'TOO_FREQUENT',
      });
      expect(await emitAck(sb, 'location:update', { lat: 999, lng: 0 })).toEqual({
        ok: false,
        reason: 'INVALID',
      });
      const notCourier = await emitAck(senderSocket, 'location:update', moved);
      expect(notCourier).toEqual({ ok: false, reason: 'FORBIDDEN' });

      // Lompatan Bandung → Flores dalam 5 dtk
      const jump = await tracking().ingest(b.userId, { lat: -8.6, lng: 121.1 }, Date.now() + 5_000);
      expect(jump).toEqual({ ok: false, reason: 'IMPLAUSIBLE_JUMP' });

      const points = await prisma().tripPoint.count({ where: { jobId: parcelId } });
      expect(points).toBe(1);

      // Snapshot saat berlangganan ulang
      const again = await emitAck<{
        ok: boolean;
        location: { lat: number };
        eta: { target: string };
      }>(senderSocket, 'subscribe', { type: 'PARCEL', id: parcelId });
      expect(again).toMatchObject({
        ok: true,
        location: { lat: moved.lat, stale: false },
        eta: { target: 'PICKUP', polyline: null },
      });
    });

    it('snapshot: heartbeat habis → posisi terakhir (stale); lacak publik hanya saat paket dibawa', async () => {
      const redis = ctx.app.get<Redis>(REDIS_CLIENT);
      await redis.del(`courier:loc:${b.userId}`); // heartbeat 30 dtk habis, courier:last (5 menit) masih ada
      const stale = await emitAck<{ ok: boolean; location: unknown }>(senderSocket, 'subscribe', {
        type: 'PARCEL',
        id: parcelId,
      });
      expect(stale).toMatchObject({
        ok: true,
        location: { courierId: b.userId, ts: expect.any(Number), stale: true },
      });

      const detail = await http()
        .get(`/api/v1/parcels/${parcelId}`)
        .set('Authorization', s.token)
        .expect(200);
      const token = (detail.body.trackingUrl as string).split('/lacak/')[1];
      const track = async () =>
        (await http().get(`/api/v1/track/${token}`).expect(200)).body as Record<string, unknown>;

      // ASSIGNED (kurir menuju titik jemput) → posisi kurir tidak dibagikan ke penerima.
      expect(await track()).toMatchObject({
        status: 'ASSIGNED',
        courier: { name: 'Budi S.' },
        dropLocation: DROP,
        courierLocation: null,
        route: null,
        etaMinutes: null,
      });

      const now = new Date();
      await prisma().parcel.update({
        where: { id: parcelId },
        data: { status: 'PICKED_UP', pickedUpAt: now },
      });
      await redis.set(
        `eta:last:PARCEL:${parcelId}`,
        JSON.stringify({
          type: 'PARCEL',
          id: parcelId,
          target: 'DROP',
          distanceMeters: 2_500,
          durationSec: 420,
          minutes: 7,
          arrivesAt: new Date(now.getTime() + 420_000).toISOString(),
          computedAt: now.toISOString(),
          polyline: '~p_i@{u|pS??',
        }),
        'EX',
        600,
      );
      const live = await track();
      expect(live).toMatchObject({
        status: 'PICKED_UP',
        courierLocation: {
          lat: expect.any(Number),
          lng: expect.any(Number),
          ts: expect.any(Number),
          stale: true,
        },
        route: '~p_i@{u|pS??',
        etaMinutes: 7,
      });
      expect(Object.keys(live.courierLocation as object).sort()).toEqual([
        'heading',
        'lat',
        'lng',
        'stale',
        'ts',
      ]);
      expect(Object.keys(live).filter((k) => /pickup|phone/i.test(k))).toEqual([]);

      // Kembalikan keadaan untuk test berikutnya.
      await prisma().parcel.update({
        where: { id: parcelId },
        data: { status: 'ASSIGNED', pickedUpAt: null },
      });
      await redis.del(`eta:last:PARCEL:${parcelId}`);
      await keepAlive();
    });

    it('AC: ETA dihitung maks 1×/menit per pekerjaan walau lokasi masuk tiap 5 dtk', async () => {
      const redis = ctx.app.get<Redis>(REDIS_CLIENT);
      await redis.del(`eta:lock:PARCEL:${parcelId}`);
      const spy = jest.spyOn(ctx.app.get(MapsService), 'route');
      const start = Date.now() + 10_000;
      for (let i = 0; i < 6; i++) {
        const r = await tracking().ingest(
          b.userId,
          { lat: -6.8842 + i * 0.0003, lng: 107.6085 },
          start + i * 5_000,
        );
        expect(r.ok).toBe(true);
      }
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockRestore();
    });

    it('gelombang habis tanpa jawaban → diperluas (kosong, dilewati) → gabungan: kurir yang sama ditawari lagi; pesanan batal → tawaran ditutup', async () => {
      const s2 = await sender();
      await keepAlive();
      const offerA = nextEvent<Offer>(sa, 'offer');
      const created = await createParcel(s2.token);
      const oa = await offerA; // B sibuk, C di luar wilayah → hanya A (gelombang 1)
      expect(oa.jobId).toBe(created.body.id);

      const closed = nextEvent<{ offerId: string; reason: string }>(sa, 'offer:closed');
      const again = nextEvent<Offer>(sa, 'offer', (o) => o.offerId !== oa.offerId);
      await prisma().dispatchOffer.update({
        where: { id: oa.offerId },
        data: { expiresAt: new Date(Date.now() - 1) },
      });
      expect(await dispatch().expire(oa.offerId)).toBe(true);
      expect(await closed).toEqual({ offerId: oa.offerId, reason: 'EXPIRED' });
      await http()
        .post(`/api/v1/courier/offers/${oa.offerId}/accept`)
        .set('Authorization', a.token)
        .expect(409);

      // Gelombang 2 (2–6 km) tidak punya kandidat → langsung gabungan: A ditawari lagi.
      const oa2 = await again;
      expect(oa2.jobId).toBe(created.body.id);
      const reoffer = await prisma().dispatchOffer.findUniqueOrThrow({
        where: { id: oa2.offerId },
      });
      expect(reoffer).toMatchObject({ courierId: a.userId, status: 'OFFERED', wave: 3 });

      const closedOnCancel = nextEvent<{ offerId: string; reason: string }>(
        sa,
        'offer:closed',
        (e) => e.offerId === oa2.offerId,
      );
      await http()
        .post(`/api/v1/parcels/${created.body.id}/cancel`)
        .set('Authorization', s2.token)
        .send({ reason: 'COURIER_TOO_LONG' })
        .expect(200);
      expect(await closedOnCancel).toEqual({ offerId: oa2.offerId, reason: 'UNAVAILABLE' });
    });
  });

  describe('dispatch makanan', () => {
    it('pencarian kurir dimulai saat warung mulai memasak', async () => {
      const cust = await registerAndVerify(http, ctx.mail, 'makan');
      const token = `Bearer ${cust.login.body.accessToken as string}`;
      await fundCustomer(ctx, admin, token, 200_000);
      const addr = await http()
        .post('/api/v1/me/addresses')
        .set('Authorization', token)
        .send({
          label: 'Kos',
          address: 'Jl. Dago No. 1, Coblong',
          receiverName: 'Sinta Rahma',
          receiverPhone: '081234567890',
          location: DROP,
        })
        .expect(201);
      const shopId = (
        await http().get('/api/v1/merchant/shop').set('Authorization', merchant.token)
      ).body.id;
      const categoryId = await menuCategoryId(ctx, merchant.token);
      const item = await http()
        .post('/api/v1/merchant/menu-items')
        .set('Authorization', merchant.token)
        .send({ categoryId: categoryId, name: 'Bakmi ayam', price: 22_000 })
        .expect(201);
      const body = {
        shopId,
        addressId: addr.body.id,
        items: [{ menuItemId: item.body.id, qty: 2 }],
        promoId: null,
      };
      const q = await http()
        .post('/api/v1/pricing/quote')
        .set('Authorization', token)
        .send(body)
        .expect(200);
      const order = await http()
        .post('/api/v1/orders')
        .set('Authorization', token)
        .set('Idempotency-Key', randomUUID())
        .send({ ...body, expectedTotal: q.body.total })
        .expect(201);
      const id = order.body.id as string;

      const early = collect<Offer>(sa, 'offer');
      await http()
        .post(`/api/v1/merchant/orders/${id}/accept`)
        .set('Authorization', merchant.token)
        .send({ prepMinutes: 10 })
        .expect(200);
      await sleep(1_000);
      expect(early.filter((o) => o.jobId === id)).toEqual([]); // belum dimasak → belum dicari

      await keepAlive();
      const offer = nextEvent<Offer>(sa, 'offer', (o) => o.jobId === id);
      await http()
        .post(`/api/v1/merchant/orders/${id}/start-cooking`)
        .set('Authorization', merchant.token)
        .expect(200);
      const o = await offer;
      expect(o).toMatchObject({
        type: 'FOOD',
        code: order.body.code,
        drop: { location: DROP },
        items: [{ name: 'Bakmi ayam', qty: 2 }],
      });
      expect(o).not.toHaveProperty('parcel');
      await http()
        .post(`/api/v1/courier/offers/${o.offerId}/accept`)
        .set('Authorization', a.token)
        .expect(200);
      const detail = await http()
        .get(`/api/v1/merchant/orders/${id}`)
        .set('Authorization', merchant.token)
        .expect(200);
      expect(detail.body.courier).toMatchObject({ name: 'Andi P.' });
    });
  });

  describe('AC: 50 kurir mengirim lokasi', () => {
    it('siaran ke room pesanan < 1 dtk untuk setiap kurir', async () => {
      const db = prisma();
      const sender = await db.user.create({
        data: {
          role: 'CUSTOMER',
          status: 'ACTIVE',
          name: 'Penerima Beban',
          email: `e2e-load-${randomUUID()}@test.antarin.dev`,
          passwordHash: 'x',
        },
      });
      const couriers = await Promise.all(
        Array.from({ length: 50 }, (_, i) =>
          db.user.create({
            data: {
              role: 'COURIER',
              status: 'ACTIVE',
              name: `Kurir Beban ${i}`,
              email: `e2e-load-k${i}-${randomUUID()}@test.antarin.dev`,
              passwordHash: 'x',
            },
          }),
        ),
      );
      const now = new Date();
      const parcels = await Promise.all(
        couriers.map((k, i) =>
          db.parcel.create({
            data: {
              code: `LOAD-${randomUUID().slice(0, 8)}-${i}`,
              senderId: sender.id,
              courierId: k.id,
              status: 'ASSIGNED',
              pickupAddress: 'Jl. Uji',
              pickupLat: PICKUP.lat,
              pickupLng: PICKUP.lng,
              senderName: 'Penerima Beban',
              dropAddress: 'Jl. Tujuan',
              dropLat: DROP.lat,
              dropLng: DROP.lng,
              receiverName: 'Raka',
              receiverPhone: '+6285712344410',
              size: 'SMALL',
              weightGrams: 1000,
              goodsType: 'DOCUMENT',
              prohibitedConsentAt: now,
              baseFee: 14_000,
              weightFee: 0,
              total: 14_000,
              distanceMeters: 1000,
              travelMinutes: 5,
              courierCutPct: 10,
              courierEarning: 12_600,
              platformEarning: 1_400,
              pinEnc: 'x',
              searchDeadline: now,
              assignedAt: now,
            },
          }),
        ),
      );
      const watcher = await open(await mintAccessToken(ctx.app, sender));
      for (const p of parcels) {
        expect(
          (await emitAck<{ ok: boolean }>(watcher, 'subscribe', { type: 'PARCEL', id: p.id })).ok,
        ).toBe(true);
      }
      const courierSockets = await Promise.all(
        couriers.map(async (k) => open(await mintAccessToken(ctx.app, k))),
      );

      // Online + pemanasan cache pekerjaan aktif, lalu mundurkan waktu terima agar lolos throttle 4 dtk.
      const t0 = Date.now() - 10_000;
      for (const k of couriers) {
        await presence().goOnline(k.id, {
          ...PICKUP,
          heading: null,
          speed: null,
          ts: t0,
          receivedAt: t0,
        });
        await tracking().ingest(k.id, PICKUP, t0 + 5_000);
        await presence().update(k.id, {
          ...PICKUP,
          heading: null,
          speed: null,
          ts: t0,
          receivedAt: t0,
        });
      }

      const measuredLat = PICKUP.lat + 0.0005;
      const received = new Map<string, number>();
      let timer: NodeJS.Timeout | undefined;
      const done = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 5_000);
        watcher.on('location', (e: { courierId: string; lat: number }) => {
          // Abaikan siaran pemanasan (titik PICKUP) yang mungkin baru tiba.
          if (e.lat !== measuredLat || received.has(e.courierId)) return;
          received.set(e.courierId, Date.now());
          if (received.size === couriers.length) resolve();
        });
      });
      const sentAt = new Map<string, number>();
      const acks = await Promise.all(
        courierSockets.map((sock, i) => {
          sentAt.set(couriers[i].id, Date.now());
          return emitAck<{ ok: boolean }>(sock, 'location:update', {
            lat: measuredLat,
            lng: PICKUP.lng,
            ts: Date.now(),
          });
        }),
      );
      expect(acks.every((x) => x.ok)).toBe(true);
      await done;
      clearTimeout(timer);
      expect(received.size).toBe(50);
      const latencies = couriers.map((k) => received.get(k.id)! - sentAt.get(k.id)!);
      expect(Math.max(...latencies)).toBeLessThan(1_000);
    });
  });
});
