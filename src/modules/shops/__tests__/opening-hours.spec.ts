import {
  type Holiday,
  computeOpenState,
  formatHHmm,
  isManualOpen,
  isOnBreak,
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

  describe('jam tutup 23:59 = sampai tengah malam', () => {
    const allDay = [1, 2, 3, 4, 5, 6, 7].map((d) => ({
      dayOfWeek: d,
      openMinute: 0,
      closeMinute: 23 * 60 + 59,
    }));

    it.each([
      '2026-11-23T23:58:59',
      '2026-11-23T23:59:00',
      '2026-11-23T23:59:59',
      '2026-11-24T00:00:00',
    ])('00:00–23:59 setiap hari: %s tetap buka (tanpa celah semenit)', (at) => {
      expect(computeOpenState(active, allDay, wib(at)).isOpen).toBe(true);
    });

    it('closesAt = 00.00 keesokan hari', () => {
      expect(scheduleStatus(allDay, wib('2026-11-23T20:00')).closesAt).toEqual(
        wib('2026-11-24T00:00'),
      );
    });

    it('hanya Senin 08:00–23:59 → Selasa 00:00 tutup', () => {
      const monday = [{ dayOfWeek: 1, openMinute: 480, closeMinute: 23 * 60 + 59 }];
      expect(scheduleStatus(monday, wib('2026-11-23T23:59:30')).open).toBe(true);
      expect(scheduleStatus(monday, wib('2026-11-24T00:00')).open).toBe(false);
    });

    it('libur Selasa tetap menutup Selasa 00:00 walau Senin buka sampai 23:59', () => {
      const holidays: Holiday[] = [{ date: '2026-11-24', closeMinute: null }];
      expect(computeOpenState(active, allDay, wib('2026-11-23T23:59:30'), holidays).isOpen).toBe(
        true,
      );
      expect(computeOpenState(active, allDay, wib('2026-11-24T00:00'), holidays).reason).toBe(
        'HOLIDAY',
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
        manual: false,
      });
    });

    it('tanpa jadwal → NO_SCHEDULE', () => {
      expect(computeOpenState(active, [], new Date()).reason).toBe('NO_SCHEDULE');
    });
  });

  describe('buka manual di luar jam (manualOpenAt)', () => {
    const manual = (since: string | null, opStatus: 'OPEN' | 'CLOSED' | 'BREAK' = 'OPEN') => ({
      isActive: true,
      opStatus,
      breakUntil: null,
      manualOpenAt: since ? wib(since) : null,
    });

    it('dibuka 22:10 setelah tutup 21:00 → buka (manual) tanpa jam tutup', () => {
      expect(
        computeOpenState(manual('2026-11-23T22:10'), weekdays, wib('2026-11-23T23:30')),
      ).toEqual({ isOpen: true, reason: null, closesAt: null, nextOpenAt: null, manual: true });
    });

    it('tetap buka lewat tengah malam sampai jam buka berikutnya', () => {
      expect(
        computeOpenState(manual('2026-11-23T22:10'), weekdays, wib('2026-11-24T03:00')).isOpen,
      ).toBe(true);
    });

    it('jam buka berikutnya tiba → jadwal biasa berlaku (buka terjadwal, bukan manual)', () => {
      expect(
        computeOpenState(manual('2026-11-23T22:10'), weekdays, wib('2026-11-24T09:00')),
      ).toMatchObject({ isOpen: true, manual: false, closesAt: wib('2026-11-24T21:00') });
    });

    it('lewat jam tutup hari berikutnya → tutup sesuai jadwal (buka manual sudah berakhir)', () => {
      expect(
        computeOpenState(manual('2026-11-23T22:10'), weekdays, wib('2026-11-24T22:00')),
      ).toMatchObject({ isOpen: false, reason: 'OUTSIDE_HOURS', manual: false });
    });

    it('ditutup manual → tutup walau manualOpenAt masih terisi', () => {
      expect(
        computeOpenState(manual('2026-11-23T22:10', 'CLOSED'), weekdays, wib('2026-11-23T23:00'))
          .reason,
      ).toBe('MANUAL_CLOSED');
    });

    it('tanpa jadwal + buka manual → buka', () => {
      expect(computeOpenState(manual('2026-11-23T22:10'), [], wib('2026-11-23T23:00')).isOpen).toBe(
        true,
      );
    });

    it('isManualOpen: belum dimulai / status bukan OPEN → false', () => {
      expect(isManualOpen(manual('2026-11-23T22:10'), weekdays, wib('2026-11-23T22:00'))).toBe(
        false,
      );
      expect(
        isManualOpen(manual('2026-11-23T22:10', 'BREAK'), weekdays, wib('2026-11-23T23:00')),
      ).toBe(false);
      expect(isManualOpen(manual(null), weekdays, wib('2026-11-23T23:00'))).toBe(false);
    });
  });

  describe('tutup sementara (breakUntil)', () => {
    const paused = (until: string | null) => ({
      isActive: true,
      opStatus: 'BREAK' as const,
      breakUntil: until ? wib(until) : null,
    });

    it('masih istirahat → BREAK, nextOpenAt = akhir istirahat bila jadwal buka saat itu', () => {
      expect(
        computeOpenState(paused('2026-11-23T13:00'), weekdays, wib('2026-11-23T12:00')),
      ).toEqual({
        isOpen: false,
        reason: 'BREAK',
        closesAt: null,
        nextOpenAt: wib('2026-11-23T13:00'),
        manual: false,
      });
    });

    it('istirahat berakhir di luar jam → nextOpenAt = jadwal buka berikutnya', () => {
      expect(
        computeOpenState(paused('2026-11-23T21:30'), weekdays, wib('2026-11-23T20:00')).nextOpenAt,
      ).toEqual(wib('2026-11-24T08:00'));
    });

    it('sudah lewat breakUntil → dianggap buka sesuai jadwal (sebelum job menyimpan OPEN)', () => {
      const shop = paused('2026-11-23T12:00');
      expect(isOnBreak(shop, wib('2026-11-23T12:00'))).toBe(false);
      expect(computeOpenState(shop, weekdays, wib('2026-11-23T12:30'))).toMatchObject({
        isOpen: true,
        reason: null,
        closesAt: wib('2026-11-23T21:00'),
      });
    });

    it('istirahat manual (tanpa breakUntil) → BREAK tanpa nextOpenAt', () => {
      expect(computeOpenState(paused(null), weekdays, wib('2026-11-23T12:00'))).toMatchObject({
        reason: 'BREAK',
        nextOpenAt: null,
      });
    });
  });

  describe('hari libur', () => {
    const closedMonday: Holiday[] = [{ date: '2026-11-23', closeMinute: null }];
    const earlyMonday: Holiday[] = [{ date: '2026-11-23', closeMinute: 900 }]; // 15:00

    it.each([['2026-11-23T12:00'], ['2026-11-23T06:00'], ['2026-11-23T22:00']])(
      'libur seharian: %s → HOLIDAY, buka lagi besok',
      (at) => {
        expect(computeOpenState(active, weekdays, wib(at), closedMonday)).toEqual({
          isOpen: false,
          reason: 'HOLIDAY',
          closesAt: null,
          nextOpenAt: wib('2026-11-24T08:00'),
          manual: false,
        });
      },
    );

    it('libur hari lain tidak berpengaruh', () => {
      expect(
        computeOpenState(active, weekdays, wib('2026-11-24T12:00'), closedMonday),
      ).toMatchObject({ isOpen: true, closesAt: wib('2026-11-24T21:00') });
    });

    it('tutup lebih awal: closesAt = jam itu, sesudahnya HOLIDAY, malam OUTSIDE_HOURS', () => {
      expect(
        computeOpenState(active, weekdays, wib('2026-11-23T12:00'), earlyMonday),
      ).toMatchObject({ isOpen: true, closesAt: wib('2026-11-23T15:00') });
      expect(
        computeOpenState(active, weekdays, wib('2026-11-23T16:00'), earlyMonday),
      ).toMatchObject({ isOpen: false, reason: 'HOLIDAY', nextOpenAt: wib('2026-11-24T08:00') });
      expect(computeOpenState(active, weekdays, wib('2026-11-23T22:00'), earlyMonday).reason).toBe(
        'OUTSIDE_HOURS',
      );
    });

    it('nextOpenAt melewati hari libur berturut-turut', () => {
      const holidays: Holiday[] = [
        { date: '2026-11-30', closeMinute: null }, // Senin
        { date: '2026-12-01', closeMinute: null }, // Selasa
      ];
      expect(nextOpening(weekdays, wib('2026-11-28T22:00'), holidays)).toEqual(
        wib('2026-12-02T08:00'),
      );
      expect(
        computeOpenState(active, weekdays, wib('2026-11-28T22:00'), holidays).nextOpenAt,
      ).toEqual(wib('2026-12-02T08:00'));
    });

    it('hari tutup-awal tetap punya jam buka pagi', () => {
      expect(
        nextOpening(weekdays, wib('2026-11-23T06:00'), [{ date: '2026-11-23', closeMinute: 600 }]),
      ).toEqual(wib('2026-11-23T08:00'));
    });

    it('jadwal hanya Senin & semua Senin ke depan libur → mencari lebih dari 7 hari', () => {
      const mondays = [{ dayOfWeek: 1, openMinute: 480, closeMinute: 1260 }];
      const holidays: Holiday[] = ['2026-11-30', '2026-12-07', '2026-12-14'].map((date) => ({
        date,
        closeMinute: null,
      }));
      expect(nextOpening(mondays, wib('2026-11-24T12:00'), holidays)).toEqual(
        wib('2026-12-21T08:00'),
      );
    });

    describe('jadwal lewat tengah malam (Senin 16:00–02:00)', () => {
      const overnight = [{ dayOfWeek: 1, openMinute: 960, closeMinute: 120 }];

      it('libur Senin membatalkan seluruh shift Senin, termasuk Selasa dini hari', () => {
        const h: Holiday[] = [{ date: '2026-11-23', closeMinute: null }];
        expect(scheduleStatus(overnight, wib('2026-11-23T22:00'), h).open).toBe(false);
        expect(computeOpenState(active, overnight, wib('2026-11-24T01:00'), h).reason).toBe(
          'HOLIDAY',
        );
      });

      it('libur Selasa memotong sisa shift Senin di 00:00', () => {
        const h: Holiday[] = [{ date: '2026-11-24', closeMinute: null }];
        expect(scheduleStatus(overnight, wib('2026-11-23T22:00'), h)).toEqual({
          open: true,
          closesAt: wib('2026-11-24T00:00'),
        });
        expect(scheduleStatus(overnight, wib('2026-11-24T01:00'), h).open).toBe(false);
      });

      it('tutup lebih awal Senin 22:00 → closesAt 22:00, Selasa dini hari tutup', () => {
        const h: Holiday[] = [{ date: '2026-11-23', closeMinute: 1320 }];
        expect(scheduleStatus(overnight, wib('2026-11-23T20:00'), h).closesAt).toEqual(
          wib('2026-11-23T22:00'),
        );
        expect(scheduleStatus(overnight, wib('2026-11-24T01:00'), h).open).toBe(false);
      });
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
