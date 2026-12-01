import type { CourierJobRef } from '@/common/types/courier-job';
import { AppException } from '@/common/exceptions/app.exception';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { RealtimeService } from '@/infrastructure/realtime/realtime.service';
import type { OrdersQueryService } from '@/modules/orders/orders-query.service';
import type { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
import { CourierAvailabilityService, INACTIVE_AFTER_MS } from '../courier-availability.service';
import type { CourierFix, CourierPresenceService } from '../courier-presence.service';

interface Session {
  id: string;
  courierId: string;
  startedAt: Date;
  endedAt: Date | null;
  endReason: string | null;
}

const NOW = new Date('2026-12-02T05:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const fixAt = (at: Date): CourierFix => ({
  lat: -6.89,
  lng: 107.6,
  heading: null,
  speed: null,
  ts: at.getTime(),
  receivedAt: at.getTime(),
});

/** Presence & sesi di memori; pekerjaan aktif per kurir bisa diatur. */
function setup() {
  const online = new Set<string>();
  const ids = new Set<string>();
  const last = new Map<string, CourierFix>();
  const sessions: Session[] = [];
  const jobs = new Map<string, CourierJobRef>();

  const presence = {
    goOnline: jest.fn((id: string, fix: CourierFix) => {
      online.add(id);
      ids.add(id);
      last.set(id, fix);
      return Promise.resolve();
    }),
    goOffline: jest.fn((id: string) => {
      online.delete(id);
      ids.delete(id);
      last.delete(id);
      return Promise.resolve();
    }),
    onlineIds: jest.fn(() => Promise.resolve([...ids])),
    forget: jest.fn((id: string) => Promise.resolve(void ids.delete(id))),
    isOnline: jest.fn((id: string) => Promise.resolve(online.has(id))),
    last: jest.fn((id: string) => Promise.resolve(last.get(id) ?? null)),
  };
  const open = (courierId: string) =>
    sessions.find((s) => s.courierId === courierId && s.endedAt === null);
  const prisma = {
    courierOnlineSession: {
      findFirst: jest.fn(({ where }: { where: { courierId: string } }) =>
        Promise.resolve(open(where.courierId) ?? null),
      ),
      findMany: jest.fn(() =>
        Promise.resolve(sessions.filter((s) => s.endedAt === null).map((s) => ({ ...s }))),
      ),
      create: jest.fn(({ data }: { data: { courierId: string; startedAt: Date } }) => {
        const s = { id: `s${sessions.length + 1}`, endedAt: null, endReason: null, ...data };
        sessions.push(s);
        return Promise.resolve(s);
      }),
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: { id: string };
          data: { endedAt: Date; endReason: string };
        }) => {
          const s = sessions.find((x) => x.id === where.id && x.endedAt === null);
          if (s) Object.assign(s, data);
          return Promise.resolve({ count: s ? 1 : 0 });
        },
      ),
    },
  };
  const realtime = { toUser: jest.fn() };
  const orders = {
    currentForCourier: jest.fn((id: string) =>
      Promise.resolve(jobs.get(id)?.type === 'FOOD' ? jobs.get(id) : null),
    ),
  };
  const parcels = {
    currentForCourier: jest.fn((id: string) =>
      Promise.resolve(jobs.get(id)?.type === 'PARCEL' ? jobs.get(id) : null),
    ),
  };
  const svc = new CourierAvailabilityService(
    prisma as unknown as PrismaService,
    presence as unknown as CourierPresenceService,
    realtime as unknown as RealtimeService,
    orders as unknown as OrdersQueryService,
    parcels as unknown as ParcelsQueryService,
  );
  return { svc, presence, sessions, jobs, realtime, online, ids, last };
}

const job = (type: 'FOOD' | 'PARCEL'): CourierJobRef => ({
  type,
  id: `${type}-1`,
  code: 'ANT-9',
  status: type === 'FOOD' ? 'COOKING' : 'ASSIGNED',
  stage: 'TO_PICKUP',
  assignedAt: NOW,
});

describe('CourierAvailabilityService: online/offline manual', () => {
  it('online membuka satu sesi (online ulang melanjutkan sesi) + courier:status MANUAL', async () => {
    const t = setup();
    await t.svc.goOnline('k1', fixAt(ago(60_000)), ago(60_000));
    await t.svc.goOnline('k1', fixAt(NOW), NOW);
    expect(t.sessions).toEqual([
      expect.objectContaining({ courierId: 'k1', startedAt: ago(60_000), endedAt: null }),
    ]);
    expect(t.realtime.toUser).toHaveBeenCalledWith('k1', 'courier:status', {
      online: true,
      reason: 'MANUAL',
    });
  });

  it('offline menutup sesi (MANUAL); 409 COURIER_HAS_ACTIVE_JOB selama ada pekerjaan berjalan', async () => {
    const t = setup();
    await t.svc.goOnline('k1', fixAt(ago(600_000)), ago(600_000));
    t.jobs.set('k1', job('PARCEL'));
    const err = await t.svc.goOffline('k1', NOW).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppException);
    expect((err as AppException).getStatus()).toBe(409);
    expect((err as AppException).getResponse()).toMatchObject({
      code: 'COURIER_HAS_ACTIVE_JOB',
      details: { type: 'PARCEL', id: 'PARCEL-1', code: 'ANT-9' },
    });
    expect(t.online.has('k1')).toBe(true);

    t.jobs.delete('k1');
    await t.svc.goOffline('k1', NOW);
    expect(t.online.has('k1')).toBe(false);
    expect(t.sessions[0]).toMatchObject({ endedAt: NOW, endReason: 'MANUAL' });
    expect(t.realtime.toUser).toHaveBeenLastCalledWith('k1', 'courier:status', {
      online: false,
      reason: 'MANUAL',
    });
  });

  it('pekerjaan aktif: makanan & kiriman sekaligus → yang paling awal ditugaskan', async () => {
    const t = setup();
    const food = { ...job('FOOD'), assignedAt: ago(1_000) };
    const parcel = { ...job('PARCEL'), assignedAt: ago(5_000) };
    const orders = { currentForCourier: jest.fn().mockResolvedValue(food) };
    const parcels = { currentForCourier: jest.fn().mockResolvedValue(parcel) };
    Object.assign(t.svc, { orders, parcels });
    expect(await t.svc.currentJob('k1')).toBe(parcel);
  });
});

describe('CourierAvailabilityService.sweepInactive (offline otomatis)', () => {
  it('tanpa lokasi ≥2 menit & tanpa pekerjaan → offline, sesi ditutup di lokasi terakhir, event INACTIVE', async () => {
    const t = setup();
    const lastAt = ago(INACTIVE_AFTER_MS + 1_000);
    await t.svc.goOnline('k1', fixAt(lastAt), ago(30 * 60_000));
    t.realtime.toUser.mockClear();

    expect(await t.svc.sweepInactive(NOW)).toBe(1);
    expect(t.online.has('k1')).toBe(false);
    expect(t.sessions[0]).toMatchObject({ endedAt: lastAt, endReason: 'INACTIVE' });
    expect(t.realtime.toUser).toHaveBeenCalledWith('k1', 'courier:status', {
      online: false,
      reason: 'INACTIVE',
    });
  });

  it('lokasi masih segar, atau ada pekerjaan aktif → tetap online', async () => {
    const t = setup();
    await t.svc.goOnline('fresh', fixAt(ago(INACTIVE_AFTER_MS - 5_000)), ago(600_000));
    await t.svc.goOnline('busy', fixAt(ago(10 * 60_000)), ago(20 * 60_000));
    t.jobs.set('busy', job('FOOD'));
    expect(await t.svc.sweepInactive(NOW)).toBe(0);
    expect([...t.online].sort()).toEqual(['busy', 'fresh']);
    expect(t.sessions.every((s) => s.endedAt === null)).toBe(true);
  });

  it('posisi terakhir sudah kedaluwarsa (TTL 5 menit) → sesi ditutup 2 menit sebelum sapuan', async () => {
    const t = setup();
    await t.svc.goOnline('k1', fixAt(ago(20 * 60_000)), ago(20 * 60_000));
    t.last.delete('k1');
    await t.svc.sweepInactive(NOW);
    expect(t.sessions[0]).toMatchObject({ endedAt: ago(INACTIVE_AFTER_MS), endReason: 'INACTIVE' });
  });

  it('id basi dibuang; sesi terbuka tanpa status online di Redis ditutup (STALE)', async () => {
    const t = setup();
    await t.svc.goOnline('k1', fixAt(NOW), ago(60 * 60_000));
    t.online.delete('k1'); // mis. Redis dibersihkan
    t.realtime.toUser.mockClear();
    expect(await t.svc.sweepInactive(NOW)).toBe(0);
    expect(t.ids.has('k1')).toBe(false);
    expect(t.sessions[0]).toMatchObject({ endedAt: NOW, endReason: 'STALE' });
    expect(t.realtime.toUser).not.toHaveBeenCalledWith('k1', 'courier:status', expect.anything());
  });
});
