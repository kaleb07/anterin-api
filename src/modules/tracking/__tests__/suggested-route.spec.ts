import { NotFoundException } from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { MapsService } from '@/infrastructure/maps/maps.service';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { RealtimeService } from '@/infrastructure/realtime/realtime.service';
import type { WorkAreasService } from '@/modules/couriers/work-areas.service';
import type { OrdersQueryService, RouteJobPoints } from '@/modules/orders/orders-query.service';
import type { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
import type { CourierPresenceService } from '../courier-presence.service';
import { TrackingService } from '../tracking.service';

const PICKUP = { lat: -6.8936, lng: 107.6163 };
const DROP = { lat: -6.8871, lng: 107.5882 };
const USER = { id: 'cust1', role: 'CUSTOMER' };

function setup(opts: {
  job: Partial<RouteJobPoints> | null;
  canWatch?: boolean;
  fix?: { lat: number; lng: number } | null;
  lastEta?: object | null;
}) {
  const job: RouteJobPoints | null = opts.job
    ? {
        status: 'ASSIGNED',
        courierId: null,
        target: 'PICKUP',
        pickup: PICKUP,
        drop: DROP,
        ...opts.job,
      }
    : null;
  const redis = {
    get: jest.fn().mockResolvedValue(opts.lastEta ? JSON.stringify(opts.lastEta) : null),
  };
  const presence = { latest: jest.fn().mockResolvedValue(opts.fix ?? null) };
  const maps = {
    route: jest.fn().mockResolvedValue({
      distanceMeters: 2_400,
      durationSec: 410,
      polyline: 'enc_route',
      source: 'ROUTES_API',
    }),
  };
  const parcels = {
    canWatch: jest.fn().mockResolvedValue(opts.canWatch ?? true),
    routePoints: jest.fn().mockResolvedValue(job),
  };
  const orders = { canWatch: jest.fn(), routePoints: jest.fn() };
  const svc = new TrackingService(
    {} as PrismaService,
    redis as unknown as Redis,
    presence as unknown as CourierPresenceService,
    {} as RealtimeService,
    maps as unknown as MapsService,
    {} as WorkAreasService,
    orders as unknown as OrdersQueryService,
    parcels as unknown as ParcelsQueryService,
  );
  return { svc, maps, presence };
}

describe('TrackingService.suggestedRoute – saran rute peta lacak', () => {
  it('bukan pihak job → 404 (tanpa memanggil Routes)', async () => {
    const t = setup({ job: {}, canWatch: false });
    await expect(t.svc.suggestedRoute(USER, 'PARCEL', 'p1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(t.maps.route).not.toHaveBeenCalled();
  });

  it('belum ada kurir → rute jemput → antar', async () => {
    const t = setup({ job: { status: 'SEARCHING_COURIER' } });
    await expect(t.svc.suggestedRoute(USER, 'PARCEL', 'p1')).resolves.toEqual({
      polyline: 'enc_route',
      from: 'PICKUP',
      target: 'DROP',
      source: 'ROUTES_API',
    });
    expect(t.maps.route).toHaveBeenCalledWith(PICKUP, DROP);
  });

  it('kurir aktif dengan lokasi → rute kurir → target (jemput)', async () => {
    const at = { lat: -6.9, lng: 107.6 };
    const t = setup({ job: { courierId: 'k1', status: 'ASSIGNED' }, fix: at });
    const r = await t.svc.suggestedRoute(USER, 'PARCEL', 'p1');
    expect(r).toMatchObject({ from: 'COURIER', target: 'PICKUP', polyline: 'enc_route' });
    expect(t.maps.route).toHaveBeenCalledWith(at, PICKUP);
  });

  it('ETA terakhir sudah punya polyline ke target yang sama → dipakai tanpa memanggil Routes', async () => {
    const t = setup({
      job: { courierId: 'k1', status: 'IN_TRANSIT', target: 'DROP' },
      lastEta: { target: 'DROP', polyline: 'enc_eta' },
    });
    await expect(t.svc.suggestedRoute(USER, 'PARCEL', 'p1')).resolves.toEqual({
      polyline: 'enc_eta',
      from: 'COURIER',
      target: 'DROP',
      source: 'ROUTES_API',
    });
    expect(t.maps.route).not.toHaveBeenCalled();
  });

  it('job selesai / batal → tanpa rute', async () => {
    for (const status of ['DELIVERED', 'CANCELLED_BY_CUSTOMER']) {
      const t = setup({ job: { status } });
      await expect(t.svc.suggestedRoute(USER, 'PARCEL', 'p1')).resolves.toMatchObject({
        polyline: null,
        source: 'NONE',
      });
      expect(t.maps.route).not.toHaveBeenCalled();
    }
  });

  it('backend memakai estimasi (kunci/izin Routes bermasalah) → polyline null, source ESTIMATE', async () => {
    const t = setup({ job: { status: 'SEARCHING_COURIER' } });
    t.maps.route.mockResolvedValueOnce({
      distanceMeters: 3_000,
      durationSec: 500,
      polyline: null,
      source: 'ESTIMATE',
    });
    await expect(t.svc.suggestedRoute(USER, 'PARCEL', 'p1')).resolves.toMatchObject({
      polyline: null,
      source: 'ESTIMATE',
    });
  });
});
