/**
 * Jam operasional warung — fungsi murni (tanpa I/O), zona WIB (UTC+7, tanpa DST).
 * dayOfWeek ISO: 1 = Senin … 7 = Minggu. Menit sejak 00:00 WIB.
 * closeMinute < openMinute = buka melewati tengah malam (mis. 16:00–02:00).
 */

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface DayHours {
  dayOfWeek: number;
  openMinute: number;
  closeMinute: number;
}

export type ClosedReason =
  /** Belum disetujui admin / dinonaktifkan. */
  | 'INACTIVE'
  /** Merchant menekan "Tutup". */
  | 'MANUAL_CLOSED'
  /** Merchant menekan "Istirahat". */
  | 'BREAK'
  /** Di luar jam operasional. */
  | 'OUTSIDE_HOURS'
  /** Tidak ada jadwal sama sekali. */
  | 'NO_SCHEDULE';

export interface OpenState {
  isOpen: boolean;
  reason: ClosedReason | null;
  /** Bila terbuka: kapan tutup. */
  closesAt: Date | null;
  /** Bila tutup karena jadwal: kapan buka lagi (layar 03b "buka 08.00"). */
  nextOpenAt: Date | null;
}

function wib(at: Date): { isoDay: number; minute: number; midnightMs: number } {
  const t = new Date(at.getTime() + WIB_OFFSET_MS);
  const midnightWib = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
  return {
    isoDay: ((t.getUTCDay() + 6) % 7) + 1,
    minute: t.getUTCHours() * 60 + t.getUTCMinutes(),
    midnightMs: midnightWib - WIB_OFFSET_MS, // 00:00 WIB hari ini dalam epoch UTC
  };
}

const shiftDay = (isoDay: number, delta: number) => ((((isoDay - 1 + delta) % 7) + 7) % 7) + 1;

/** Apakah `at` berada dalam jadwal; bila ya, kapan tutup. */
export function scheduleStatus(
  hours: DayHours[],
  at: Date,
): { open: boolean; closesAt: Date | null } {
  const { isoDay, minute, midnightMs } = wib(at);
  const byDay = new Map(hours.map((h) => [h.dayOfWeek, h]));

  const today = byDay.get(isoDay);
  if (today) {
    const overnight = today.closeMinute < today.openMinute;
    if (!overnight && minute >= today.openMinute && minute < today.closeMinute) {
      return { open: true, closesAt: new Date(midnightMs + today.closeMinute * 60_000) };
    }
    if (overnight && minute >= today.openMinute) {
      return { open: true, closesAt: new Date(midnightMs + DAY_MS + today.closeMinute * 60_000) };
    }
  }
  // Sisa jadwal semalam dari hari sebelumnya (mis. Senin 16:00–02:00 → Selasa 01:00 masih buka).
  const yesterday = byDay.get(shiftDay(isoDay, -1));
  if (yesterday && yesterday.closeMinute < yesterday.openMinute && minute < yesterday.closeMinute) {
    return { open: true, closesAt: new Date(midnightMs + yesterday.closeMinute * 60_000) };
  }
  return { open: false, closesAt: null };
}

/** Waktu buka berikutnya (> at), maksimal 7 hari ke depan. */
export function nextOpening(hours: DayHours[], at: Date): Date | null {
  const { isoDay, midnightMs } = wib(at);
  const byDay = new Map(hours.map((h) => [h.dayOfWeek, h]));
  for (let d = 0; d <= 7; d++) {
    const h = byDay.get(shiftDay(isoDay, d));
    if (!h) continue;
    const openAt = midnightMs + d * DAY_MS + h.openMinute * 60_000;
    if (openAt > at.getTime()) return new Date(openAt);
  }
  return null;
}

export function computeOpenState(
  shop: { isActive: boolean; opStatus: 'OPEN' | 'CLOSED' | 'BREAK' },
  hours: DayHours[],
  at: Date = new Date(),
): OpenState {
  const closed = (reason: ClosedReason, nextOpenAt: Date | null = null): OpenState => ({
    isOpen: false,
    reason,
    closesAt: null,
    nextOpenAt,
  });
  if (!shop.isActive) return closed('INACTIVE');
  if (shop.opStatus === 'CLOSED') return closed('MANUAL_CLOSED');
  if (shop.opStatus === 'BREAK') return closed('BREAK');
  if (hours.length === 0) return closed('NO_SCHEDULE');

  const s = scheduleStatus(hours, at);
  if (s.open) return { isOpen: true, reason: null, closesAt: s.closesAt, nextOpenAt: null };
  return closed('OUTSIDE_HOURS', nextOpening(hours, at));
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
