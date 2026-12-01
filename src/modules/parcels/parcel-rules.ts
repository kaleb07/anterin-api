import type { CancelledBy, CourierStage } from '@/common/types/courier-job';
import type { ParcelStatus } from '@/infrastructure/prisma/generated/enums';
import type { LineInput } from '@/modules/ledger/ledger-rules';
import {
  type ParcelSize,
  type ParcelTariff,
  parcelDeliveryFee,
} from '@/modules/pricing/delivery-fee';

/**
 * Aturan kirim barang (task.md Fase 7) — murni, tanpa I/O.
 *
 * SEARCHING_COURIER → ASSIGNED (menuju jemput) → PICKED_UP → IN_TRANSIT → DELIVERED (PIN cocok)
 * SEARCHING_COURIER → NO_COURIER (15 menit)
 * SEARCHING_COURIER | ASSIGNED → CANCELLED_BY_CUSTOMER   ← sebelum paket diambil
 */
export type ParcelActor = 'CUSTOMER' | 'COURIER' | 'SYSTEM' | 'ADMIN';
export type ParcelAction =
  | 'ASSIGN'
  | 'EXPIRE'
  | 'CANCEL'
  | 'PICK_UP'
  | 'START_DELIVERY'
  | 'DELIVER'
  | 'ADMIN_COMPLETE'
  | 'ADMIN_CANCEL';

export const PARCEL_TRANSITIONS: Record<
  ParcelAction,
  { from: readonly ParcelStatus[]; to: ParcelStatus; actor: ParcelActor }
> = {
  /** Hook dispatch (Fase 8). */
  ASSIGN: { from: ['SEARCHING_COURIER'], to: 'ASSIGNED', actor: 'SYSTEM' },
  EXPIRE: { from: ['SEARCHING_COURIER'], to: 'NO_COURIER', actor: 'SYSTEM' },
  CANCEL: {
    from: ['SEARCHING_COURIER', 'ASSIGNED'],
    to: 'CANCELLED_BY_CUSTOMER',
    actor: 'CUSTOMER',
  },
  /** Wajib foto bukti jemput. */
  PICK_UP: { from: ['ASSIGNED'], to: 'PICKED_UP', actor: 'COURIER' },
  START_DELIVERY: { from: ['PICKED_UP'], to: 'IN_TRANSIT', actor: 'COURIER' },
  /** Hanya bila PIN cocok. */
  DELIVER: { from: ['IN_TRANSIT'], to: 'DELIVERED', actor: 'COURIER' },
  /** Keputusan tiket (mis. PIN terkunci): tandai diterima tanpa PIN, kurir dibayar. */
  ADMIN_COMPLETE: { from: ['IN_TRANSIT'], to: 'DELIVERED', actor: 'ADMIN' },
  ADMIN_CANCEL: {
    from: ['SEARCHING_COURIER', 'ASSIGNED', 'PICKED_UP', 'IN_TRANSIT'],
    to: 'CANCELLED_BY_ADMIN',
    actor: 'ADMIN',
  },
};

export const PARCEL_REFUND_ACTIONS: ReadonlySet<ParcelAction> = new Set([
  'EXPIRE',
  'CANCEL',
  'ADMIN_CANCEL',
]);

export const PARCEL_ACTIVE: readonly ParcelStatus[] = [
  'SEARCHING_COURIER',
  'ASSIGNED',
  'PICKED_UP',
  'IN_TRANSIT',
];
/** Kurir sedang menjemput/membawa kiriman: lokasi & ETA disiarkan, kurir dianggap sibuk untuk dispatch. */
export const PARCEL_COURIER_ACTIVE: readonly ParcelStatus[] = [
  'ASSIGNED',
  'PICKED_UP',
  'IN_TRANSIT',
];
/** Lokasi kurir & rute boleh dilihat penerima (halaman lacak publik) hanya selama paket dibawa. */
export const PARCEL_PUBLIC_LIVE: readonly ParcelStatus[] = ['PICKED_UP', 'IN_TRANSIT'];

/**
 * Privasi kurir di halaman lacak publik: posisi hanya dibagikan setelah paket dijemput sampai
 * kiriman berakhir, dan hanya bila ada kurir yang ditugaskan.
 */
export function publicLiveAllowed(p: { status: ParcelStatus; courierId: string | null }): boolean {
  return p.courierId !== null && PARCEL_PUBLIC_LIVE.includes(p.status);
}

export const PARCEL_CANCELLED: readonly ParcelStatus[] = [
  'NO_COURIER',
  'CANCELLED_BY_CUSTOMER',
  'CANCELLED_BY_ADMIN',
];

// ───────────── Tahap kurir (K13) ─────────────

/** Tombol kurir kirim barang: transisi state machine + "Saya sudah di tujuan". */
export type CourierParcelAction = ParcelAction | 'ARRIVED_DROP';

type StageParcel = {
  status: ParcelStatus;
  arrivedAtPickupAt: Date | null;
  arrivedAtDropAt: Date | null;
};

/**
 * Menuju jemput (ASSIGNED) → di lokasi jemput (sudah "tiba") → paket dibawa (PICKED_UP, tombol
 * "Antar"; IN_TRANSIT) → di tujuan (sudah "tiba", serahkan dengan PIN) → selesai / batal.
 */
export function parcelCourierStage(p: StageParcel): CourierStage {
  if (PARCEL_CANCELLED.includes(p.status)) return 'CANCELLED';
  switch (p.status) {
    case 'DELIVERED':
      return 'DONE';
    case 'PICKED_UP':
    case 'IN_TRANSIT':
      return p.arrivedAtDropAt ? 'AT_DROP' : 'TO_DROP';
    default:
      return p.arrivedAtPickupAt ? 'AT_PICKUP' : 'TO_PICKUP';
  }
}

/** Siapa yang membatalkan kiriman (socket `job:cancelled`). */
export function parcelCancelledBy(status: ParcelStatus): CancelledBy {
  switch (status) {
    case 'CANCELLED_BY_CUSTOMER':
      return 'SENDER';
    case 'CANCELLED_BY_ADMIN':
      return 'ADMIN';
    default:
      return 'SYSTEM';
  }
}

export class IllegalParcelTransitionError extends Error {
  constructor(
    readonly from: ParcelStatus,
    readonly action: ParcelAction,
    readonly reason: 'STATUS' | 'ACTOR',
  ) {
    super(`Transisi ${action} tidak diizinkan dari ${from} (${reason})`);
  }
}

export function nextParcelStatus(
  from: ParcelStatus,
  action: ParcelAction,
  actor: ParcelActor,
): ParcelStatus {
  const t = PARCEL_TRANSITIONS[action];
  if (t.actor !== actor) throw new IllegalParcelTransitionError(from, action, 'ACTOR');
  if (!t.from.includes(from)) throw new IllegalParcelTransitionError(from, action, 'STATUS');
  return t.to;
}

export function parcelActions(status: ParcelStatus, actor: ParcelActor): ParcelAction[] {
  return (Object.keys(PARCEL_TRANSITIONS) as ParcelAction[]).filter(
    (a) => PARCEL_TRANSITIONS[a].actor === actor && PARCEL_TRANSITIONS[a].from.includes(status),
  );
}

// ───────────── Ukuran & ongkir (05) ─────────────

export const PARCEL_SIZES: Record<
  ParcelSize,
  { label: string; dimensions: string; maxKg: number; hint: string }
> = {
  SMALL: {
    label: 'Kecil',
    dimensions: '30×20×10 cm',
    maxKg: 5,
    hint: 'Dokumen, aksesori, atau barang kecil.',
  },
  MEDIUM: {
    label: 'Sedang',
    dimensions: '40×30×20 cm',
    maxKg: 10,
    hint: 'Cocok untuk sepatu, tas, makanan kemasan, atau barang seukuran kotak sepatu.',
  },
  LARGE: {
    label: 'Besar',
    dimensions: '60×40×40 cm',
    maxKg: 20,
    hint: 'Barang besar seukuran kardus sedang.',
  },
};

export const PIN_MAX_ATTEMPTS = 5;

export interface ParcelFee {
  baseFee: number;
  weightFee: number;
  total: number;
}

/** Rincian ongkir (05e): "Tarif dasar · Sedang" + "Tambahan berat". */
export function parcelFee(size: ParcelSize, weightKg: number, t: ParcelTariff): ParcelFee {
  if (!Number.isInteger(weightKg) || weightKg < 1 || weightKg > PARCEL_SIZES[size].maxKg) {
    throw new RangeError(`Berat ${weightKg} kg di luar batas ukuran ${size}`);
  }
  const total = parcelDeliveryFee(size, weightKg * 1000, t);
  const baseFee = { SMALL: t.small, MEDIUM: t.medium, LARGE: t.large }[size];
  return { baseFee, weightFee: total - baseFee, total };
}

/** Kurir = ongkir − potongan; sisanya komisi platform. */
export function splitParcel(
  total: number,
  courierCutPct: number,
): { courierEarning: number; platformEarning: number } {
  if (!Number.isInteger(total) || total < 0) throw new Error('Ongkir tidak valid');
  const cut = Math.round((total * courierCutPct) / 100);
  return { courierEarning: total - cut, platformEarning: cut };
}

export function parcelSettlementLines(p: {
  senderId: string;
  courierId: string;
  total: number;
  courierEarning: number;
  platformEarning: number;
}): LineInput[] {
  const lines: LineInput[] = [
    { account: { userId: p.senderId, type: 'USER_HELD' }, debit: p.total },
    { account: { userId: p.courierId, type: 'USER_AVAILABLE' }, credit: p.courierEarning },
    { account: { system: 'COMMISSION' }, credit: p.platformEarning },
  ];
  return lines.filter((l) => (l.debit ?? 0) + (l.credit ?? 0) > 0);
}
