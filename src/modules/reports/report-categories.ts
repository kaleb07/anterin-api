import type { TicketCategory, TicketPriority } from '@/infrastructure/prisma/generated/enums';

export type ReporterRole = 'CUSTOMER' | 'MERCHANT' | 'COURIER' | 'SYSTEM';
export type JobKind = 'FOOD' | 'PARCEL';
export type Funder = 'MERCHANT' | 'COURIER' | 'PLATFORM';

interface CategoryRule {
  label: string;
  role: ReporterRole;
  priority: TicketPriority;
  jobs: readonly JobKind[];
  /** Foto bukti wajib (06e: rusak/kualitas). */
  photoRequired?: boolean;
  /** Item pesanan wajib dipilih (makanan). */
  itemsRequired?: boolean;
  /** Penanggung refund yang disarankan untuk admin. */
  funder: Partial<Record<JobKind, Funder>>;
}

/** Jenis laporan per pelapor (06e pelanggan, M13 warung, K07 kurir) + aturan & prioritas. */
export const CATEGORY_RULES: Record<TicketCategory, CategoryRule> = {
  PIN_LOCKED: {
    label: 'PIN serah terima salah 5×',
    role: 'SYSTEM',
    priority: 'HIGH',
    jobs: ['PARCEL'],
    funder: {},
  },
  ITEM_MISSING: {
    label: 'Item kurang atau salah',
    role: 'CUSTOMER',
    priority: 'NORMAL',
    jobs: ['FOOD'],
    itemsRequired: true,
    funder: { FOOD: 'MERCHANT' },
  },
  DAMAGED: {
    label: 'Pesanan rusak atau tumpah',
    role: 'CUSTOMER',
    priority: 'NORMAL',
    jobs: ['FOOD', 'PARCEL'],
    photoRequired: true,
    itemsRequired: true,
    funder: { FOOD: 'MERCHANT', PARCEL: 'COURIER' },
  },
  QUALITY: {
    label: 'Kualitas tidak sesuai',
    role: 'CUSTOMER',
    priority: 'NORMAL',
    jobs: ['FOOD'],
    photoRequired: true,
    itemsRequired: true,
    funder: { FOOD: 'MERCHANT' },
  },
  NOT_RECEIVED: {
    label: 'Pesanan tidak sampai',
    role: 'CUSTOMER',
    priority: 'HIGH',
    jobs: ['FOOD', 'PARCEL'],
    funder: { FOOD: 'COURIER', PARCEL: 'COURIER' },
  },
  COURIER_ISSUE: {
    label: 'Masalah dengan kurir',
    role: 'CUSTOMER',
    priority: 'NORMAL',
    jobs: ['FOOD', 'PARCEL'],
    funder: { FOOD: 'COURIER', PARCEL: 'COURIER' },
  },
  CUSTOMER_OTHER: {
    label: 'Lainnya',
    role: 'CUSTOMER',
    priority: 'NORMAL',
    jobs: ['FOOD', 'PARCEL'],
    funder: { FOOD: 'PLATFORM', PARCEL: 'PLATFORM' },
  },
  CANNOT_PROCESS: {
    label: 'Warung tidak bisa memproses',
    role: 'MERCHANT',
    priority: 'HIGH',
    jobs: ['FOOD'],
    funder: {},
  },
  CUSTOMER_CANCEL_REQUEST: {
    label: 'Pelanggan minta batal',
    role: 'MERCHANT',
    priority: 'NORMAL',
    jobs: ['FOOD'],
    funder: {},
  },
  MERCHANT_OTHER: {
    label: 'Kendala warung lainnya',
    role: 'MERCHANT',
    priority: 'NORMAL',
    jobs: ['FOOD'],
    funder: {},
  },
  CUSTOMER_UNREACHABLE: {
    label: 'Pelanggan tidak bisa dihubungi',
    role: 'COURIER',
    priority: 'HIGH',
    jobs: ['FOOD', 'PARCEL'],
    funder: {},
  },
  ADDRESS_NOT_FOUND: {
    label: 'Alamat tidak ditemukan',
    role: 'COURIER',
    priority: 'HIGH',
    jobs: ['FOOD', 'PARCEL'],
    funder: {},
  },
  ORDER_REFUSED: {
    label: 'Pesanan ditolak penerima',
    role: 'COURIER',
    priority: 'HIGH',
    jobs: ['FOOD', 'PARCEL'],
    funder: {},
  },
  VEHICLE_PROBLEM: {
    label: 'Kendaraan bermasalah',
    role: 'COURIER',
    priority: 'NORMAL',
    jobs: ['FOOD', 'PARCEL'],
    funder: {},
  },
  ACCIDENT: {
    label: 'Kecelakaan atau darurat',
    role: 'COURIER',
    priority: 'HIGH',
    jobs: ['FOOD', 'PARCEL'],
    funder: {},
  },
  COURIER_OTHER: {
    label: 'Kendala kurir lainnya',
    role: 'COURIER',
    priority: 'NORMAL',
    jobs: ['FOOD', 'PARCEL'],
    funder: {},
  },
};

export const categoriesFor = (role: ReporterRole): TicketCategory[] =>
  (Object.keys(CATEGORY_RULES) as TicketCategory[]).filter((c) => CATEGORY_RULES[c].role === role);

/** Laporan pelanggan maksimal 7 hari setelah pesanan selesai (06c). */
export const REPORT_WINDOW_MS = 7 * 86_400_000;

/**
 * Batas refund (AC Fase 9): tidak melebihi nilai item yang dilaporkan, atau total pesanan bila
 * tanpa item, dikurangi refund yang sudah diberikan untuk pesanan yang sama.
 */
export function refundCap(input: {
  jobTotal: number;
  itemsValue: number | null;
  alreadyRefunded: number;
}): number {
  const base =
    input.itemsValue === null ? input.jobTotal : Math.min(input.itemsValue, input.jobTotal);
  return Math.max(0, Math.min(base, input.jobTotal - input.alreadyRefunded));
}

/** Pembagian beban refund: mitra sejauh saldo tersedianya, sisanya platform. */
export function refundShares(
  amount: number,
  funder: Funder,
  partnerAvailable: number,
): { partner: number; platform: number } {
  if (funder === 'PLATFORM') return { partner: 0, platform: amount };
  const partner = Math.max(0, Math.min(amount, partnerAvailable));
  return { partner, platform: amount - partner };
}
