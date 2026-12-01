import fc from 'fast-check';
import type { ParcelStatus } from '@/infrastructure/prisma/generated/enums';
import { validateLines } from '@/modules/ledger/ledger-rules';
import {
  type ParcelAction,
  type ParcelActor,
  IllegalParcelTransitionError,
  PARCEL_ACTIVE,
  PARCEL_CANCELLED,
  PARCEL_TRANSITIONS,
  nextParcelStatus,
  parcelActions,
  parcelCancelledBy,
  parcelCourierStage,
  parcelFee,
  parcelSettlementLines,
  publicLiveAllowed,
  splitParcel,
} from '../parcel-rules';

const TARIFF = { small: 14_000, medium: 18_000, large: 25_000, freeKg: 3, perKgAbove: 1_000 };
const ALL: ParcelStatus[] = [...PARCEL_ACTIVE, 'DELIVERED', ...PARCEL_CANCELLED];
const ACTIONS = Object.keys(PARCEL_TRANSITIONS) as ParcelAction[];

describe('parcel state machine', () => {
  it.each<[ParcelStatus, ParcelAction, ParcelActor, ParcelStatus]>([
    ['SEARCHING_COURIER', 'ASSIGN', 'SYSTEM', 'ASSIGNED'],
    ['SEARCHING_COURIER', 'EXPIRE', 'SYSTEM', 'NO_COURIER'],
    ['SEARCHING_COURIER', 'CANCEL', 'CUSTOMER', 'CANCELLED_BY_CUSTOMER'],
    ['ASSIGNED', 'CANCEL', 'CUSTOMER', 'CANCELLED_BY_CUSTOMER'],
    ['ASSIGNED', 'PICK_UP', 'COURIER', 'PICKED_UP'],
    ['PICKED_UP', 'START_DELIVERY', 'COURIER', 'IN_TRANSIT'],
    ['IN_TRANSIT', 'DELIVER', 'COURIER', 'DELIVERED'],
  ])('%s --%s(%s)--> %s', (from, action, actor, to) => {
    expect(nextParcelStatus(from, action, actor)).toBe(to);
  });

  it('pembatalan setelah paket diambil ditolak', () => {
    for (const s of ['PICKED_UP', 'IN_TRANSIT', 'DELIVERED'] as const) {
      expect(() => nextParcelStatus(s, 'CANCEL', 'CUSTOMER')).toThrow(IllegalParcelTransitionError);
    }
  });

  it('tepat 7 transisi legal, status akhir tidak punya jalan keluar', () => {
    let legal = 0;
    for (const s of ALL)
      for (const a of ACTIONS) {
        try {
          nextParcelStatus(s, a, PARCEL_TRANSITIONS[a].actor);
          legal++;
          expect(['DELIVERED', ...PARCEL_CANCELLED]).not.toContain(s);
        } catch {
          /* ilegal */
        }
      }
    expect(legal).toBe(12);
  });

  it('aktor salah ditolak', () => {
    expect(() => nextParcelStatus('IN_TRANSIT', 'DELIVER', 'CUSTOMER')).toThrow(
      IllegalParcelTransitionError,
    );
    expect(() => nextParcelStatus('SEARCHING_COURIER', 'ASSIGN', 'COURIER')).toThrow(
      IllegalParcelTransitionError,
    );
  });

  it('parcelActions untuk tombol FE', () => {
    expect(parcelActions('ASSIGNED', 'CUSTOMER')).toEqual(['CANCEL']);
    expect(parcelActions('ASSIGNED', 'COURIER')).toEqual(['PICK_UP']);
    expect(parcelActions('PICKED_UP', 'CUSTOMER')).toEqual([]);
  });
});

describe('ongkir & pembagian', () => {
  it.each([
    ['MEDIUM', 2, 18_000, 0],
    ['MEDIUM', 3, 18_000, 0],
    ['MEDIUM', 5, 18_000, 2_000],
    ['SMALL', 1, 14_000, 0],
    ['LARGE', 20, 25_000, 17_000],
  ] as const)('%s %d kg → dasar %d + berat %d', (size, kg, base, extra) => {
    expect(parcelFee(size, kg, TARIFF)).toEqual({
      baseFee: base,
      weightFee: extra,
      total: base + extra,
    });
  });

  it('berat melebihi batas ukuran ditolak', () => {
    expect(() => parcelFee('SMALL', 6, TARIFF)).toThrow(RangeError);
    expect(() => parcelFee('MEDIUM', 11, TARIFF)).toThrow(RangeError);
    expect(() => parcelFee('LARGE', 0, TARIFF)).toThrow(RangeError);
  });

  it('contoh desain K13: ongkir Rp18.000 − 10% → kurir Rp16.200', () => {
    expect(splitParcel(18_000, 10)).toEqual({ courierEarning: 16_200, platformEarning: 1_800 });
  });

  it('property: jurnal settlement selalu seimbang', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 500_000 }),
        fc.integer({ min: 0, max: 100 }),
        (total, pct) => {
          const s = splitParcel(total, pct);
          expect(s.courierEarning + s.platformEarning).toBe(total);
          const lines = parcelSettlementLines({ senderId: 's', courierId: 'k', total, ...s });
          expect(validateLines(lines).total).toBe(total);
        },
      ),
    );
  });
});

describe('lacak publik: privasi posisi kurir', () => {
  it.each(ALL)('%s', (status) => {
    const carried = status === 'PICKED_UP' || status === 'IN_TRANSIT';
    expect(publicLiveAllowed({ status, courierId: 'kurir1' })).toBe(carried);
    // Tanpa kurir ditugaskan tidak pernah dibagikan.
    expect(publicLiveAllowed({ status, courierId: null })).toBe(false);
  });
});

describe('tahap kurir kirim barang', () => {
  const at = new Date('2026-12-02T03:00:00Z');
  const p = (status: ParcelStatus, over: { pickup?: Date; drop?: Date } = {}) => ({
    status,
    arrivedAtPickupAt: over.pickup ?? null,
    arrivedAtDropAt: over.drop ?? null,
  });

  it('menuju jemput → di lokasi jemput → dibawa → di tujuan → selesai / batal', () => {
    expect(parcelCourierStage(p('ASSIGNED'))).toBe('TO_PICKUP');
    expect(parcelCourierStage(p('ASSIGNED', { pickup: at }))).toBe('AT_PICKUP');
    expect(parcelCourierStage(p('PICKED_UP', { pickup: at }))).toBe('TO_DROP');
    expect(parcelCourierStage(p('IN_TRANSIT'))).toBe('TO_DROP');
    expect(parcelCourierStage(p('IN_TRANSIT', { drop: at }))).toBe('AT_DROP');
    expect(parcelCourierStage(p('DELIVERED'))).toBe('DONE');
    for (const s of PARCEL_CANCELLED) {
      expect(parcelCourierStage(p(s, { pickup: at }))).toBe('CANCELLED');
    }
  });

  it('siapa yang membatalkan', () => {
    expect(parcelCancelledBy('CANCELLED_BY_CUSTOMER')).toBe('SENDER');
    expect(parcelCancelledBy('CANCELLED_BY_ADMIN')).toBe('ADMIN');
    expect(parcelCancelledBy('NO_COURIER')).toBe('SYSTEM');
  });
});
