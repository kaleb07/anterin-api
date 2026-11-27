import {
  computeOpenState,
  formatHHmm,
  nextOpening,
  parseHHmm,
  scheduleStatus,
} from '../opening-hours';

/** Waktu WIB → Date (UTC). 2026-11-23 adalah Senin. */
const wib = (iso: string) => new Date(`${iso}+07:00`);

// Senin–Sabtu 08:00–21:00, Minggu tutup (seperti Bakmi Jaya di M10)
const weekdays = [1, 2, 3, 4, 5, 6].map((d) => ({
  dayOfWeek: d,
  openMinute: 480,
  closeMinute: 1260,
}));
const active = { isActive: true, opStatus: 'OPEN' as const };

describe('opening-hours', () => {
  it.each([
    ['2026-11-23T08:00', true],
    ['2026-11-23T07:59', false],
    ['2026-11-23T20:59', true],
    ['2026-11-23T21:00', false], // jam tutup eksklusif
    ['2026-11-29T12:00', false], // Minggu
  ])('jadwal biasa: %s → buka=%s', (at, open) => {
    expect(scheduleStatus(weekdays, wib(at)).open).toBe(open);
  });

  it('closesAt pada hari yang sama', () => {
    expect(scheduleStatus(weekdays, wib('2026-11-23T10:00')).closesAt).toEqual(
      wib('2026-11-23T21:00'),
    );
  });

  describe('melewati tengah malam (16:00–02:00, hanya Senin)', () => {
    const overnight = [{ dayOfWeek: 1, openMinute: 960, closeMinute: 120 }];
    it.each([
      ['2026-11-23T15:59', false],
      ['2026-11-23T16:00', true],
      ['2026-11-23T23:59', true],
      ['2026-11-24T01:30', true], // Selasa dini hari, sisa jadwal Senin
      ['2026-11-24T02:00', false],
      ['2026-11-24T16:00', false], // Selasa tidak ada jadwal
    ])('%s → buka=%s', (at, open) => {
      expect(scheduleStatus(overnight, wib(at)).open).toBe(open);
    });

    it('closesAt keesokan hari', () => {
      expect(scheduleStatus(overnight, wib('2026-11-23T22:00')).closesAt).toEqual(
        wib('2026-11-24T02:00'),
      );
    });
  });

  describe('nextOpening (layar 03b "Buka lagi besok pukul 08.00")', () => {
    it.each([
      ['2026-11-23T06:00', '2026-11-23T08:00'], // pagi, buka hari ini
      ['2026-11-23T22:00', '2026-11-24T08:00'], // malam, besok
      ['2026-11-28T22:00', '2026-11-30T08:00'], // Sabtu malam → lewati Minggu
    ])('%s → %s', (at, next) => {
      expect(nextOpening(weekdays, wib(at))).toEqual(wib(next));
    });

    it('tanpa jadwal → null', () => expect(nextOpening([], new Date())).toBeNull());
  });

  describe('computeOpenState', () => {
    it('buka sesuai jadwal', () => {
      expect(computeOpenState(active, weekdays, wib('2026-11-23T12:00'))).toMatchObject({
        isOpen: true,
        reason: null,
      });
    });

    it.each([
      [{ isActive: false, opStatus: 'OPEN' as const }, 'INACTIVE'],
      [{ isActive: true, opStatus: 'CLOSED' as const }, 'MANUAL_CLOSED'],
      [{ isActive: true, opStatus: 'BREAK' as const }, 'BREAK'],
    ])('%o → %s walau dalam jam buka', (shop, reason) => {
      expect(computeOpenState(shop, weekdays, wib('2026-11-23T12:00'))).toMatchObject({
        isOpen: false,
        reason,
      });
    });

    it('di luar jam → OUTSIDE_HOURS + nextOpenAt', () => {
      expect(computeOpenState(active, weekdays, wib('2026-11-23T22:00'))).toEqual({
        isOpen: false,
        reason: 'OUTSIDE_HOURS',
        closesAt: null,
        nextOpenAt: wib('2026-11-24T08:00'),
      });
    });

    it('tanpa jadwal → NO_SCHEDULE', () => {
      expect(computeOpenState(active, [], new Date()).reason).toBe('NO_SCHEDULE');
    });
  });

  it('parse/format HH:mm', () => {
    expect(parseHHmm('08:00')).toBe(480);
    expect(parseHHmm('23:59')).toBe(1439);
    expect(formatHHmm(1260)).toBe('21:00');
    expect(() => parseHHmm('24:00')).toThrow();
    expect(() => parseHHmm('8:00')).toThrow();
  });
});
