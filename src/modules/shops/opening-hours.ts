/**
 * Jam operasional warung — fungsi murni (tanpa I/O), zona WIB (UTC+7, tanpa DST).
 * dayOfWeek ISO: 1 = Senin … 7 = Minggu. Menit sejak 00:00 WIB.
 * closeMinute < openMinute = buka melewati tengah malam (mis. 16:00–02:00).
 */

import { DAY_MS, wibDateStart, wibParts as wib } from '@/common/utils/wib';

export interface DayHours {
  dayOfWeek: number;
  openMinute: number;
  closeMinute: number;
}

/**
 * Hari libur warung (M10). `closeMinute` null = tutup seharian (tanggal WIB itu, termasuk sisa
 * jadwal semalam dari hari sebelumnya, dan shift yang dimulai hari itu batal seluruhnya).
 * Selain itu = tutup lebih awal: semua jadwal pada/sesudah menit itu di tanggal tersebut dipotong
 * (termasuk bagian lewat tengah malam dari shift hari itu).
 */
export interface Holiday {
  /** "YYYY-MM-DD" (WIB). */
  date: string;
  closeMinute: number | null;
}

export type ClosedReason =
  /** Belum disetujui admin / dinonaktifkan. */
  | 'INACTIVE'
  /** Merchant menekan "Tutup". */
  | 'MANUAL_CLOSED'
  /** Merchant menekan "Istirahat" / "Tutup sementara". */
  | 'BREAK'
  /** Hari libur / sudah tutup lebih awal hari ini. */
  | 'HOLIDAY'
  /** Di luar jam operasional. */
  | 'OUTSIDE_HOURS'
  /** Tidak ada jadwal sama sekali. */
  | 'NO_SCHEDULE';

export interface OpenState {
  isOpen: boolean;
  reason: ClosedReason | null;
  /** Bila terbuka: kapan tutup. */
  closesAt: Date | null;
  /** Bila tutup karena jadwal/libur/istirahat berbatas waktu: kapan buka lagi (layar 03b "buka 08.00"). */
  nextOpenAt: Date | null;
  /** Buka karena merchant membuka manual di luar jam operasional (bukan karena jadwal). */
  manual: boolean;
}

export interface ShopOpenInput {
  isActive: boolean;
  opStatus: 'OPEN' | 'CLOSED' | 'BREAK';
  /** Akhir "tutup sementara"; null/undefined = istirahat manual (tanpa buka otomatis). */
  breakUntil?: Date | null;
  /** Buka manual di luar jam sejak waktu ini (lihat `isManualOpen`). */
  manualOpenAt?: Date | null;
}

interface Span {
  start: number;
  end: number;
}

const MINUTE_MS = 60_000;
/** Batas pencarian jadwal buka berikutnya (hari libur bisa berderet). */
const MAX_LOOKAHEAD_DAYS = 400;

const shiftDay = (isoDay: number, delta: number) => ((((isoDay - 1 + delta) % 7) + 7) % 7) + 1;

/**
 * Jam tutup 23:59 = sampai tengah malam (24.00). Input jam hanya sampai 23:59, jadi tanpa ini
 * "00:00–23:59" (buka seharian) justru tutup semenit tiap malam (23.59–00.00 WIB).
 */
export const END_OF_DAY_MINUTE = 23 * 60 + 59;

/** Shift jadwal yang dimulai pada hari (00:00 WIB = `midnightMs`). */
function shiftOf(byDay: Map<number, DayHours>, midnightMs: number, isoDay: number): Span | null {
  const h = byDay.get(isoDay);
  if (!h) return null;
  const overnight = h.closeMinute < h.openMinute;
  const closeMinute = h.closeMinute === END_OF_DAY_MINUTE ? 24 * 60 : h.closeMinute;
  return {
    start: midnightMs + h.openMinute * MINUTE_MS,
    end: midnightMs + (overnight ? DAY_MS : 0) + closeMinute * MINUTE_MS,
  };
}

/** Rentang waktu yang ditutup karena hari libur. */
function holidayClosures(byDay: Map<number, DayHours>, holidays: Holiday[]): Span[] {
  return holidays.map((h) => {
    const midnight = wibDateStart(h.date).getTime();
    const own = shiftOf(byDay, midnight, wib(new Date(midnight)).isoDay);
    return {
      start: midnight + (h.closeMinute ?? 0) * MINUTE_MS,
      end: Math.max(midnight + DAY_MS, own?.end ?? 0),
    };
  });
}

function subtract(span: Span, closures: Span[]): Span[] {
  let parts = [span];
  for (const c of closures) {
    parts = parts.flatMap((p) => {
      if (c.end <= p.start || c.start >= p.end) return [p];
      const out: Span[] = [];
      if (c.start > p.start) out.push({ start: p.start, end: c.start });
      if (c.end < p.end) out.push({ start: c.end, end: p.end });
      return out;
    });
  }
  return parts;
}

/** Shift hari ke-`d` relatif terhadap hari `at` (WIB), sudah dipotong hari libur. */
function spansOfDay(hours: DayHours[], at: Date, d: number, holidays: Holiday[]): Span[] {
  const { isoDay, midnightMs } = wib(at);
  const byDay = new Map(hours.map((h) => [h.dayOfWeek, h]));
  const shift = shiftOf(byDay, midnightMs + d * DAY_MS, shiftDay(isoDay, d));
  if (!shift) return [];
  return holidays.length ? subtract(shift, holidayClosures(byDay, holidays)) : [shift];
}

/** Apakah `at` berada dalam jadwal (dengan hari libur); bila ya, kapan tutup. */
export function scheduleStatus(
  hours: DayHours[],
  at: Date,
  holidays: Holiday[] = [],
): { open: boolean; closesAt: Date | null } {
  const t = at.getTime();
  // Shift hari ini dulu, lalu sisa jadwal semalam dari hari sebelumnya (mis. Senin 16:00–02:00 →
  // Selasa 01:00 masih buka).
  const spans = [...spansOfDay(hours, at, 0, holidays), ...spansOfDay(hours, at, -1, holidays)];
  const hit = spans.find((s) => s.start <= t && t < s.end);
  return hit ? { open: true, closesAt: new Date(hit.end) } : { open: false, closesAt: null };
}

/** Waktu buka berikutnya (> at), melewati hari libur. Tanpa hari libur: maksimal 7 hari ke depan. */
export function nextOpening(hours: DayHours[], at: Date, holidays: Holiday[] = []): Date | null {
  if (!hours.length) return null;
  const t = at.getTime();
  const lookahead = Math.min(MAX_LOOKAHEAD_DAYS, 7 * (holidays.length + 1));
  for (let d = 0; d <= lookahead; d++) {
    const next = spansOfDay(hours, at, d, holidays).find((s) => s.start > t);
    if (next) return new Date(next.start);
  }
  return null;
}

/** Istirahat masih berlaku? "Tutup sementara" yang sudah lewat `breakUntil` dianggap selesai. */
export function isOnBreak(shop: ShopOpenInput, at: Date): boolean {
  return (
    shop.opStatus === 'BREAK' && (!shop.breakUntil || shop.breakUntil.getTime() > at.getTime())
  );
}

export function computeOpenState(
  shop: ShopOpenInput,
  hours: DayHours[],
  at: Date = new Date(),
  holidays: Holiday[] = [],
): OpenState {
  const closed = (reason: ClosedReason, nextOpenAt: Date | null = null): OpenState => ({
    isOpen: false,
    reason,
    closesAt: null,
    nextOpenAt,
    manual: false,
  });
  const manualOpen: OpenState = {
    isOpen: true,
    reason: null,
    closesAt: null,
    nextOpenAt: null,
    manual: true,
  };
  if (!shop.isActive) return closed('INACTIVE');
  if (shop.opStatus === 'CLOSED') return closed('MANUAL_CLOSED');
  if (isOnBreak(shop, at)) {
    const until = shop.breakUntil;
    if (!until) return closed('BREAK');
    // Buka lagi tepat saat istirahat berakhir bila jadwal buka saat itu; selain itu jadwal berikutnya.
    return closed(
      'BREAK',
      scheduleStatus(hours, until, holidays).open ? until : nextOpening(hours, until, holidays),
    );
  }
  if (hours.length === 0)
    return isManualOpen(shop, hours, at, holidays) ? manualOpen : closed('NO_SCHEDULE');

  const s = scheduleStatus(hours, at, holidays);
  if (s.open) {
    return { isOpen: true, reason: null, closesAt: s.closesAt, nextOpenAt: null, manual: false };
  }
  if (isManualOpen(shop, hours, at, holidays)) return manualOpen;
  const today = holidays.find((h) => h.date === wib(at).date);
  // Libur seharian, atau jadwal biasa sebenarnya buka (dipotong libur / tutup lebih awal).
  const holiday =
    (today !== undefined && today.closeMinute === null) || scheduleStatus(hours, at).open;
  return closed(holiday ? 'HOLIDAY' : 'OUTSIDE_HOURS', nextOpening(hours, at, holidays));
}

/**
 * Buka manual di luar jam: status OPEN dan `manualOpenAt` terisi. Berlaku sampai merchant menutup
 * (opStatus berubah → `manualOpenAt` dikosongkan) atau sampai jam buka terjadwal berikutnya sejak
 * dibuka — setelah itu jadwal biasa yang berlaku (termasuk tutup normal di jam tutup).
 */
export function isManualOpen(
  shop: ShopOpenInput,
  hours: DayHours[],
  at: Date,
  holidays: Holiday[] = [],
): boolean {
  const since = shop.manualOpenAt;
  if (shop.opStatus !== 'OPEN' || !since || since.getTime() > at.getTime()) return false;
  const end = nextOpening(hours, since, holidays);
  return end === null || at.getTime() < end.getTime();
}

/** "08:00" ↔ 480 */
export function parseHHmm(value: string): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!m) throw new Error(`Format jam tidak valid: ${value}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export function formatHHmm(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}
