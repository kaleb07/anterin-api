import { Logger } from '@nestjs/common';
import { AppException } from '@/common/exceptions/app.exception';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { NotificationsService } from '@/modules/notifications/notifications.service';
import {
  AreaWaitlistService,
  type ClaimedRow,
  areaAvailableCopy,
  normalizeWaitlistLabel,
} from '../area-waitlist.service';
import { becameAvailable } from '../areas-admin.service';
import type { ServiceAreasService } from '../service-areas.service';

const USER = 'cust1';
const AREA = { id: 'area1', name: 'Jatinangor', city: 'Kab. Sumedang' };

function claimed(over: Partial<ClaimedRow> = {}): ClaimedRow {
  return {
    user_id: USER,
    label: 'Jatinangor, Sumedang',
    area_id: AREA.id,
    area_name: AREA.name,
    city: AREA.city,
    serves_food: true,
    serves_parcel: true,
    ...over,
  };
}

function setup(opts: { hit?: { active: boolean } | null; claimed?: ClaimedRow[] } = {}) {
  const sql: string[] = [];
  const queryRaw = jest.fn(
    (strings: TemplateStringsArray, ..._params: unknown[]): Promise<unknown[]> => {
      const text = strings.join('?');
      sql.push(text);
      if (text.includes('INSERT INTO area_waitlist')) {
        return Promise.resolve([
          {
            lat: -6.93,
            lng: 107.77,
            label: 'Jatinangor',
            created_at: new Date('2026-12-01T00:00:00Z'),
            notified_at: null,
          },
        ]);
      }
      if (text.includes('UPDATE area_waitlist')) return Promise.resolve(opts.claimed ?? []);
      return Promise.resolve([]);
    },
  );
  const updateMany = jest.fn(() => Promise.resolve({ count: 1 }));
  const deleteMany = jest.fn(() => Promise.resolve({ count: 0 }));
  const prisma = {
    $queryRaw: queryRaw,
    areaWaitlistEntry: { updateMany, deleteMany },
  } as unknown as PrismaService;
  const locate = jest.fn(() =>
    Promise.resolve(
      opts.hit === undefined || opts.hit === null
        ? null
        : { ...AREA, active: opts.hit.active, food: true, parcel: true },
    ),
  );
  const areas = { locate } as unknown as ServiceAreasService;
  const notify = jest.fn((..._args: unknown[]) => Promise.resolve({}));
  const notifications = { notify } as unknown as NotificationsService;
  const svc = new AreaWaitlistService(prisma, areas, notifications);
  return { svc, sql, queryRaw, updateMany, deleteMany, locate, notify };
}

describe('AreaWaitlistService', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  describe('join', () => {
    it('409 AREA_ALREADY_AVAILABLE bila titik sudah di area aktif (tanpa menyimpan)', async () => {
      const t = setup({ hit: { active: true } });
      const err = await t.svc.join(USER, { lat: -6.93, lng: 107.77 }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AppException);
      const e = err as AppException;
      expect(e.getStatus()).toBe(409);
      expect(e.code).toBe('AREA_ALREADY_AVAILABLE');
      expect(e.details).toEqual({ area: AREA });
      expect(t.queryRaw).not.toHaveBeenCalled();
    });

    it.each([
      ['di luar semua area', null],
      ['di area nonaktif', { active: false }],
    ])('%s → upsert & mengembalikan entri', async (_, hit) => {
      const t = setup({ hit });
      const r = await t.svc.join(USER, { lat: -6.93, lng: 107.77, label: '  Jatinangor  ' });
      expect(r).toEqual({
        lat: -6.93,
        lng: 107.77,
        label: 'Jatinangor',
        createdAt: new Date('2026-12-01T00:00:00Z'),
        notifiedAt: null,
      });
      expect(t.locate).toHaveBeenCalledWith({ lat: -6.93, lng: 107.77 });
      expect(t.sql[0]).toContain('ON CONFLICT (user_id) DO UPDATE');
      expect(t.sql[0]).toContain('notified_at = NULL');
      // Parameter: id, user, lng, lat, label (trim)
      const params = t.queryRaw.mock.calls[0].slice(1);
      expect(params.slice(1)).toEqual([USER, 107.77, -6.93, 'Jatinangor']);
    });
  });

  it('leave idempoten (deleteMany per user)', async () => {
    const t = setup();
    await t.svc.leave(USER);
    await t.svc.leave(USER);
    expect(t.deleteMany).toHaveBeenCalledWith({ where: { userId: USER } });
  });

  describe('notifyAreaAvailable', () => {
    it('klaim atomik lalu satu notifikasi in-app per user (tanpa email)', async () => {
      const t = setup({ claimed: [claimed(), claimed({ user_id: 'cust2', label: null })] });
      expect(await t.svc.notifyAreaAvailable(AREA.id)).toBe(2);
      const claim = t.sql.find((s) => s.includes('UPDATE area_waitlist'))!;
      expect(claim).toContain('w.notified_at IS NULL');
      expect(claim).toContain('ST_Contains(a.polygon, w.location)');
      expect(claim).toContain('a.active');
      expect(t.notify).toHaveBeenCalledTimes(2);
      expect(t.notify.mock.calls[0]).toEqual([
        USER,
        {
          category: 'SYSTEM',
          type: 'area.available',
          title: 'Antarin sudah tersedia di Jatinangor',
          body: 'Kamu sekarang bisa pesan makanan dan kirim barang di sekitar Jatinangor, Sumedang.',
          data: { areaId: AREA.id, areaName: AREA.name, city: AREA.city },
        },
      ]);
      // Argumen ke-3 (email) tidak pernah dikirim.
      expect(t.notify.mock.calls.every((c) => c.length === 2)).toBe(true);
      expect((t.notify.mock.calls[1][1] as { body: string }).body).toContain(
        'di sekitar Jatinangor.',
      );
      expect(t.updateMany).not.toHaveBeenCalled();
    });

    it('tidak ada yang diklaim (sudah dinotifikasi / di luar area) → tidak ada notifikasi', async () => {
      const t = setup({ claimed: [] });
      expect(await t.svc.notifyAreaAvailable(AREA.id)).toBe(0);
      expect(t.notify).not.toHaveBeenCalled();
    });

    it('gagal kirim ke satu user → klaimnya dilepas, user lain tetap dapat', async () => {
      const t = setup({ claimed: [claimed(), claimed({ user_id: 'cust2' })] });
      t.notify.mockImplementationOnce(() => Promise.reject(new Error('db down')));
      expect(await t.svc.notifyAreaAvailable(AREA.id)).toBe(1);
      expect(t.updateMany).toHaveBeenCalledWith({
        where: { userId: USER, notifiedAt: { not: null } },
        data: { notifiedAt: null },
      });
      expect(t.notify).toHaveBeenCalledTimes(2);
    });

    it('versi latar belakang tidak pernah melempar', async () => {
      const t = setup();
      t.queryRaw.mockImplementationOnce(() => Promise.reject(new Error('boom')));
      expect(() => t.svc.notifyAreaAvailableInBackground(AREA.id)).not.toThrow();
      await new Promise((r) => setImmediate(r));
      expect(t.notify).not.toHaveBeenCalled();
    });
  });
});

describe('aturan daftar tunggu', () => {
  it('normalizeWaitlistLabel: trim, kosong → null, maks 120', () => {
    expect(normalizeWaitlistLabel(undefined)).toBeNull();
    expect(normalizeWaitlistLabel(null)).toBeNull();
    expect(normalizeWaitlistLabel('   ')).toBeNull();
    expect(normalizeWaitlistLabel(' Jatinangor ')).toBe('Jatinangor');
    expect(normalizeWaitlistLabel('x'.repeat(130))).toHaveLength(120);
  });

  it('areaAvailableCopy menyesuaikan layanan area', () => {
    const name = 'Jatinangor';
    expect(areaAvailableCopy({ name, food: true, parcel: false }, null).body).toBe(
      'Kamu sekarang bisa pesan makanan di sekitar Jatinangor.',
    );
    expect(areaAvailableCopy({ name, food: false, parcel: true }, 'Kos').body).toBe(
      'Kamu sekarang bisa kirim barang di sekitar Kos.',
    );
    expect(areaAvailableCopy({ name, food: true, parcel: true }, null)).toEqual({
      title: 'Antarin sudah tersedia di Jatinangor',
      body: 'Kamu sekarang bisa pesan makanan dan kirim barang di sekitar Jatinangor.',
    });
  });

  it.each([
    // wasActive, active, polygonChanged → memicu?
    [false, true, false, true], // diaktifkan
    [false, true, true, true], // dibuat aktif / digambar ulang + diaktifkan
    [true, true, true, true], // batas digeser saat aktif
    [true, true, false, false], // ubah nama/jam/tarif saja
    [true, false, true, false], // dinonaktifkan
    [false, false, true, false], // area nonaktif digeser
  ])(
    'becameAvailable(wasActive=%s, active=%s, polygonChanged=%s) = %s',
    (wasActive, active, polygonChanged, expected) => {
      expect(becameAvailable({ wasActive, active, polygonChanged })).toBe(expected);
    },
  );
});
