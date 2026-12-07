/** Aturan promo — fungsi murni (tanpa I/O). Waktu dievaluasi dalam WIB. */
import { wibParts } from '@/common/utils/wib';

export type PromoType = 'PCT' | 'NOMINAL' | 'ITEM_PRICE' | 'DELIVERY_FEE';

export interface PromoRule {
  id: string;
  /** null = promo platform. */
  shopId: string | null;
  type: PromoType;
  status: 'DRAFT' | 'ACTIVE' | 'INACTIVE';
  title: string;
  percent: number | null;
  amount: number | null;
  maxDiscount: number | null;
  minSubtotal: number;
  scope: 'ALL' | 'SELECTED';
  stackWithSpecialPrice: boolean;
  startsAt: Date;
  /** Eksklusif. */
  endsAt: Date;
  daysOfWeek: number[];
  startMinute: number | null;
  endMinute: number | null;
  quotaTotal: number | null;
  usedCount: number;
  customerLimit: 'UNLIMITED' | 'ONCE_PER_DAY' | 'ONCE_PER_PROMO';
  /** Menu pilihan (SELECTED) → itemId; ITEM_PRICE → harga spesial per itemId. */
  items: Map<string, number | null>;
  /** Promo platform: wilayah layanan yang berlaku; kosong = semua wilayah. */
  areaIds: string[];
}

/** Berlaku di wilayah warung? Kosong = semua wilayah; warung tanpa wilayah → hanya promo umum. */
export function inArea(
  rule: Pick<PromoRule, 'areaIds'>,
  areaId: string | null | undefined,
): boolean {
  return rule.areaIds.length === 0 || (!!areaId && rule.areaIds.includes(areaId));
}

/** Pemakaian promo oleh pelanggan ini (dari PromoRedemption). */
export interface CustomerUsage {
  total: number;
  today: number;
}

export type IneligibleReason =
  | 'INACTIVE'
  | 'NOT_STARTED'
  | 'EXPIRED'
  | 'DAY_NOT_ALLOWED'
  | 'OUTSIDE_TIME'
  | 'QUOTA_EXHAUSTED'
  | 'CUSTOMER_LIMIT'
  | 'MIN_SUBTOTAL'
  | 'NO_ELIGIBLE_ITEMS';

/** Pesan untuk FE (04b, mis. promo abu-abu). `shortfall` diisi untuk MIN_SUBTOTAL. */
export function reasonMessage(reason: IneligibleReason, shortfall = 0): string {
  const rp = (n: number) => `Rp${n.toLocaleString('id-ID')}`;
  return {
    INACTIVE: 'Promo tidak aktif.',
    NOT_STARTED: 'Promo belum dimulai.',
    EXPIRED: 'Promo sudah berakhir.',
    DAY_NOT_ALLOWED: 'Promo tidak berlaku hari ini.',
    OUTSIDE_TIME: 'Promo hanya berlaku di jam tertentu.',
    QUOTA_EXHAUSTED: 'Kuota promo sudah habis.',
    CUSTOMER_LIMIT: 'Kamu sudah memakai promo ini.',
    MIN_SUBTOTAL: `Belanja ${rp(shortfall)} lagi untuk memakai promo ini.`,
    NO_ELIGIBLE_ITEMS: 'Tidak ada menu di keranjang yang berlaku untuk promo ini.',
  }[reason];
}

/**
 * Apakah promo sedang berlaku sekarang (status, periode, hari, jam, kuota) dan belum
 * melewati batas per pelanggan. Tidak memeriksa isi keranjang.
 */
export function liveCheck(
  promo: PromoRule,
  at: Date,
  usage?: CustomerUsage,
): IneligibleReason | null {
  if (promo.status !== 'ACTIVE') return 'INACTIVE';
  const t = at.getTime();
  if (t < promo.startsAt.getTime()) return 'NOT_STARTED';
  if (t >= promo.endsAt.getTime()) return 'EXPIRED';
  const { isoDay, minute } = wibParts(at);
  if (promo.daysOfWeek.length && !promo.daysOfWeek.includes(isoDay)) return 'DAY_NOT_ALLOWED';
  if (promo.startMinute !== null && promo.endMinute !== null) {
    if (minute < promo.startMinute || minute >= promo.endMinute) return 'OUTSIDE_TIME';
  }
  if (promo.quotaTotal !== null && promo.usedCount >= promo.quotaTotal) return 'QUOTA_EXHAUSTED';
  if (usage) {
    if (promo.customerLimit === 'ONCE_PER_PROMO' && usage.total > 0) return 'CUSTOMER_LIMIT';
    if (promo.customerLimit === 'ONCE_PER_DAY' && usage.today > 0) return 'CUSTOMER_LIMIT';
  }
  return null;
}

/** Potongan keranjang dari dasar perhitungan (sudah termasuk batas maks & tidak melebihi dasar). */
export function cartDiscount(promo: PromoRule, base: number): number {
  if (base <= 0) return 0;
  if (promo.type === 'PCT') {
    const raw = Math.floor((base * (promo.percent ?? 0)) / 100);
    return Math.min(raw, promo.maxDiscount ?? Number.MAX_SAFE_INTEGER, base);
  }
  if (promo.type === 'NOMINAL') return Math.min(promo.amount ?? 0, base);
  return 0;
}
