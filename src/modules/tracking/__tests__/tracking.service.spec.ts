import type { Redis } from 'ioredis';
import type { JobStatusEvent } from '@/common/events/job-events';
import type { MapsService } from '@/infrastructure/maps/maps.service';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { RealtimeService } from '@/infrastructure/realtime/realtime.service';
import type { WorkAreasService } from '@/modules/couriers/work-areas.service';
import type { CourierJob, OrdersQueryService } from '@/modules/orders/orders-query.service';
import type { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
import { type CourierFix, CourierPresenceService } from '../courier-presence.service';
import { type EtaPayload, TrackingService } from '../tracking.service';

/** Redis minimal untuk presence & tracking (TTL tidak disimulasikan: kedaluwarsa = `del`). */
class FakeRedis {
  data = new Map<string, string>();

  get(key: string): Promise<string | null> {
    return Promise.resolve(this.data.get(key) ?? null);
  }
  set(key: string, value: string, ...opts: (string | number)[]): Promise<'OK' | null> {
    if (opts.includes('NX') && this.data.has(key)) return Promise.resolve(null);
    this.data.set(key, value);
    return Promise.resolve('OK');
  }
  del(...keys: string[]): Promise<number> {
    return Promise.resolve(keys.filter((k) => this.data.delete(k)).length);
  }
  exists(key: string): Promise<number> {
    return Promise.resolve(this.data.has(key) ? 1 : 0);
  }
  mget(...keys: string[]): Promise<(string | null)[]> {
    return Promise.resolve(keys.map((k) => this.data.get(k) ?? null));
  }
  multi() {
    const ops: (() => Promise<unknown>)[] = [];
    const chain = {
      geoadd: () => chain,
      zrem: () => chain,
      sadd: () => chain,
      srem: () => chain,
      set: (k: string, v: string, ...o: (string | number)[]) => {
        ops.push(() => this.set(k, v, ...o));
        return chain;
      },
      del: (...k: string[]) => {
        ops.push(() => this.del(...k));
        return chain;
      },
      exec: () => Promise.all(ops.map((op) => op())),
    };
    return chain;
  }
}

const COURIER = 'kurir1';
const PARCEL = 'parcel1';
const PICKUP = { lat: -6.8936, lng: 107.6163 };
const DROP = { lat: -6.8871, lng: 107.5882 };

function setup() {
  const redis = new FakeRedis();
  const presence = new CourierPresenceService(redis as unknown as Redis);
  const rows = new Map<string, { courierId: string | null; status: string }>();
  const findUnique = ({ where }: { where: { id: string } }) =>
    Promise.resolve(rows.get(where.id) ?? null);
  const prisma = {
    order: { findUnique: jest.fn(findUnique) },
    parcel: { findUnique: jest.fn(findUnique) },
    tripPoint: { create: jest.fn().mockResolvedValue({}) },
  };
  const realtime = { toJob: jest.fn(), toUser: jest.fn() };
  const maps = {
    route: jest.fn().mockResolvedValue({
      distanceMeters: 2_400,
      durationSec: 410,
      polyline: 'enc_polyline',
      source: 'ROUTES_API',
    }),
  };
  const workAreas = { presence: jest.fn().mockResolvedValue({ inside: true, areas: [] }) };
  const job: CourierJob = {
    type: 'PARCEL',
    id: PARCEL,
    code: 'ANT-1',
    status: 'IN_TRANSIT',
    target: 'DROP',
    pickup: PICKUP,
    drop: DROP,
  };
  const orders = { activeForCourier: jest.fn().mockResolvedValue([]) };
  const parcels = { activeForCourier: jest.fn().mockResolvedValue([job]) };
  const svc = new TrackingService(
    prisma as unknown as PrismaService,
    redis as unknown as Redis,
    presence,
    realtime as unknown as RealtimeService,
    maps as unknown as MapsService,
    workAreas as unknown as WorkAreasService,
    orders as unknown as OrdersQueryService,
    parcels as unknown as ParcelsQueryService,
  );
  return { svc, redis, presence, rows, realtime, maps };
}

const fix = (over: Partial<CourierFix> = {}): CourierFix => ({
  lat: -6.89,
  lng: 107.6,
  heading: 90,
  speed: 7,
  ts: 1_700_000_000_000,
  receivedAt: 1_700_000_000_000,
  ...over,
});

const etaOf = (target: 'PICKUP' | 'DROP', polyline: string | null = 'enc'): EtaPayload => ({
  type: 'PARCEL',
  id: PARCEL,
  target,
  distanceMeters: 1_000,
  durationSec: 300,
  minutes: 5,
  arrivesAt: '2026-11-30T10:05:00.000Z',
  computedAt: '2026-11-30T10:00:00.000Z',
  polyline,
});

describe('TrackingService: ETA + polyline', () => {
  it('event `eta` & `eta:last` membawa polyline rute kurir → target; snapshot ikut', async () => {
    const t = setup();
    t.rows.set(PARCEL, { courierId: COURIER, status: 'IN_TRANSIT' });
    await t.presence.goOnline(COURIER, fix({ receivedAt: 0 }));

    const r = await t.svc.ingest(COURIER, { lat: -6.889, lng: 107.6, heading: 80 }, 10_000);
    expect(r).toMatchObject({ ok: true, jobs: 1 });
    expect(t.maps.route).toHaveBeenCalledWith({ lat: -6.889, lng: 107.6 }, DROP);

    const etaCall = t.realtime.toJob.mock.calls.find((c) => c[2] === 'eta');
    expect(etaCall?.[3]).toMatchObject({
      type: 'PARCEL',
      id: PARCEL,
      target: 'DROP',
      minutes: 7,
      polyline: 'enc_polyline',
    });
    expect(JSON.parse(t.redis.data.get(`eta:last:PARCEL:${PARCEL}`)!)).toEqual(etaCall?.[3]);
    expect((await t.svc.snapshot('PARCEL', PARCEL)).eta?.polyline).toBe('enc_polyline');
  });

  it('ETA lama di Redis (sebelum ada polyline) → polyline null', async () => {
    const t = setup();
    const { polyline: _drop, ...legacy } = etaOf('DROP');
    t.redis.data.set(`eta:last:PARCEL:${PARCEL}`, JSON.stringify(legacy));
    expect((await t.svc.snapshot('PARCEL', PARCEL)).eta).toEqual({ ...legacy, polyline: null });
  });
});

describe('TrackingService.snapshot: posisi terakhir', () => {
  it('segar → stale false; heartbeat habis & pekerjaan aktif → posisi terakhir, stale true', async () => {
    const t = setup();
    t.rows.set(PARCEL, { courierId: COURIER, status: 'ASSIGNED' });
    await t.presence.update(COURIER, fix());

    expect((await t.svc.snapshot('PARCEL', PARCEL)).location).toEqual({
      courierId: COURIER,
      lat: -6.89,
      lng: 107.6,
      heading: 90,
      speed: 7,
      ts: 1_700_000_000_000,
      stale: false,
    });

    await t.redis.del(`courier:loc:${COURIER}`);
    expect((await t.svc.snapshot('PARCEL', PARCEL)).location).toMatchObject({
      courierId: COURIER,
      ts: 1_700_000_000_000,
      stale: true,
    });

    // Makanan: status aktif yang sama dengan siaran (ACCEPTED..PICKED_UP).
    t.rows.set('order1', { courierId: COURIER, status: 'COOKING' });
    expect((await t.svc.snapshot('FOOD', 'order1')).location).toMatchObject({ stale: true });
  });

  it('pekerjaan sudah berakhir / tanpa kurir / kurir offline → tidak ada posisi terakhir', async () => {
    const t = setup();
    await t.presence.update(COURIER, fix());
    await t.redis.del(`courier:loc:${COURIER}`);

    t.rows.set(PARCEL, { courierId: COURIER, status: 'DELIVERED' });
    expect((await t.svc.snapshot('PARCEL', PARCEL)).location).toBeNull();
    t.rows.set('order1', { courierId: COURIER, status: 'DELIVERED' });
    expect((await t.svc.snapshot('FOOD', 'order1')).location).toBeNull();
    t.rows.set(PARCEL, { courierId: null, status: 'SEARCHING_COURIER' });
    expect((await t.svc.snapshot('PARCEL', PARCEL)).location).toBeNull();
    expect(await t.svc.snapshot('PARCEL', 'tidak-ada')).toEqual({ location: null, eta: null });

    t.rows.set(PARCEL, { courierId: COURIER, status: 'IN_TRANSIT' });
    await t.presence.goOffline(COURIER);
    expect((await t.svc.snapshot('PARCEL', PARCEL)).location).toBeNull();
  });
});

describe('TrackingService.publicLive: privasi halaman lacak penerima', () => {
  const none = { courierLocation: null, route: null, etaMinutes: null };

  it('sebelum dijemput, setelah selesai/batal, atau tanpa kurir → tidak ada posisi/rute', async () => {
    const t = setup();
    await t.presence.update(COURIER, fix());
    t.redis.data.set(`eta:last:PARCEL:${PARCEL}`, JSON.stringify(etaOf('DROP')));
    for (const status of [
      'SEARCHING_COURIER',
      'ASSIGNED',
      'DELIVERED',
      'CANCELLED_BY_CUSTOMER',
    ] as const) {
      expect(await t.svc.publicLive({ id: PARCEL, status, courierId: COURIER })).toEqual(none);
    }
    expect(await t.svc.publicLive({ id: PARCEL, status: 'IN_TRANSIT', courierId: null })).toEqual(
      none,
    );
  });

  it('PICKED_UP/IN_TRANSIT → posisi (tanpa kecepatan/id), rute & menit dari ETA ke titik antar', async () => {
    const t = setup();
    await t.presence.update(COURIER, fix());
    t.redis.data.set(`eta:last:PARCEL:${PARCEL}`, JSON.stringify(etaOf('DROP')));
    expect(await t.svc.publicLive({ id: PARCEL, status: 'PICKED_UP', courierId: COURIER })).toEqual(
      {
        courierLocation: {
          lat: -6.89,
          lng: 107.6,
          heading: 90,
          ts: 1_700_000_000_000,
          stale: false,
        },
        route: 'enc',
        etaMinutes: 5,
      },
    );

    // Heartbeat habis → posisi terakhir (stale); ETA masih menuju titik jemput → rute & menit null.
    await t.redis.del(`courier:loc:${COURIER}`);
    t.redis.data.set(`eta:last:PARCEL:${PARCEL}`, JSON.stringify(etaOf('PICKUP')));
    expect(
      await t.svc.publicLive({ id: PARCEL, status: 'IN_TRANSIT', courierId: COURIER }),
    ).toMatchObject({ courierLocation: { stale: true }, route: null, etaMinutes: null });

    // Tidak ada posisi ≤5 menit.
    await t.redis.del(`courier:last:${COURIER}`, `eta:last:PARCEL:${PARCEL}`);
    expect(
      await t.svc.publicLive({ id: PARCEL, status: 'IN_TRANSIT', courierId: COURIER }),
    ).toEqual(none);
  });
});

describe('TrackingService.onJobStatus: job:cancelled ke kurir yang ditugaskan', () => {
  const at = new Date('2026-12-02T05:00:00Z');
  const event = (over: Partial<JobStatusEvent>): JobStatusEvent => ({
    type: 'PARCEL',
    id: PARCEL,
    code: 'ANT-1',
    status: 'CANCELLED_BY_CUSTOMER',
    prevStatus: 'ASSIGNED',
    courierId: COURIER,
    customerId: 'pengirim1',
    at,
    ...over,
  });

  it('kiriman dibatalkan pengirim → SENDER, alasan, catatan, tahap sebelum batal', async () => {
    const t = setup();
    Object.assign(t.svc, {
      parcels: {
        byIds: jest.fn().mockResolvedValue([
          {
            id: PARCEL,
            code: 'ANT-1',
            status: 'CANCELLED_BY_CUSTOMER',
            cancelReason: 'NOT_READY',
            cancelNote: 'Barang belum dikemas',
            cancelledAt: at,
            arrivedAtPickupAt: new Date('2026-12-02T04:55:00Z'),
            arrivedAtDropAt: null,
          },
        ]),
      },
    });
    await t.svc.onJobStatus(event({}));
    expect(t.realtime.toUser).toHaveBeenCalledWith(COURIER, 'job:cancelled', {
      type: 'PARCEL',
      id: PARCEL,
      code: 'ANT-1',
      cancelledBy: 'SENDER',
      reason: 'NOT_READY',
      note: 'Barang belum dikemas',
      at: at.toISOString(),
      stageAtCancel: 'AT_PICKUP',
    });
  });

  it('pesanan makanan dibatalkan admin saat dibawa → ADMIN, tahap TO_DROP', async () => {
    const t = setup();
    Object.assign(t.svc, {
      orders: {
        getById: jest.fn().mockResolvedValue({
          id: 'order1',
          code: 'ANT-2',
          status: 'CANCELLED_BY_ADMIN',
          cancelReason: null,
          cancelNote: 'Pelanggan tidak bisa dihubungi',
          cancelledAt: at,
          courierArrivedPickupAt: at,
          courierArrivedDropAt: null,
        }),
      },
    });
    await t.svc.onJobStatus(
      event({
        type: 'FOOD',
        id: 'order1',
        code: 'ANT-2',
        status: 'CANCELLED_BY_ADMIN',
        prevStatus: 'PICKED_UP',
      }),
    );
    expect(t.realtime.toUser).toHaveBeenCalledWith(
      COURIER,
      'job:cancelled',
      expect.objectContaining({
        type: 'FOOD',
        cancelledBy: 'ADMIN',
        reason: null,
        note: 'Pelanggan tidak bisa dihubungi',
        stageAtCancel: 'TO_DROP',
      }),
    );
  });

  it('kurir dilepas admin ("Ganti kurir") → job:cancelled ADMIN/REASSIGNED ke kurir lama + status ke room', async () => {
    const t = setup();
    await t.redis.set(`courier:jobs:${COURIER}`, '[]');
    await t.redis.set(`eta:last:PARCEL:${PARCEL}`, JSON.stringify(etaOf('PICKUP')));
    await t.svc.onJobStatus(
      event({
        status: 'SEARCHING_COURIER',
        prevStatus: 'ASSIGNED',
        courierId: null,
        courierUnassigned: { courierId: COURIER, stage: 'AT_PICKUP', note: 'Ban bocor' },
      }),
    );
    expect(t.realtime.toUser).toHaveBeenCalledWith(COURIER, 'job:cancelled', {
      type: 'PARCEL',
      id: PARCEL,
      code: 'ANT-1',
      cancelledBy: 'ADMIN',
      reason: 'REASSIGNED',
      note: 'Ban bocor',
      at: at.toISOString(),
      stageAtCancel: 'AT_PICKUP',
    });
    expect(t.realtime.toJob).toHaveBeenCalledWith(
      'PARCEL',
      PARCEL,
      'status',
      expect.objectContaining({
        status: 'SEARCHING_COURIER',
        courierAssigned: false,
        courierUnassigned: true,
      }),
    );
    expect(t.redis.data.has(`courier:jobs:${COURIER}`)).toBe(false);
    expect(t.redis.data.has(`eta:last:PARCEL:${PARCEL}`)).toBe(false);
  });

  it('tanpa kurir / bukan pembatalan / penugasan → tidak ada job:cancelled', async () => {
    const t = setup();
    await t.svc.onJobStatus(event({ courierId: null }));
    await t.svc.onJobStatus(event({ status: 'PICKED_UP', prevStatus: 'ASSIGNED' }));
    await t.svc.onJobStatus(event({ status: 'ASSIGNED', courierAssigned: true }));
    expect(t.realtime.toUser).not.toHaveBeenCalledWith(
      expect.anything(),
      'job:cancelled',
      expect.anything(),
    );
  });
});
