import {
  acceptanceRate,
  onlineMinutes,
  ratingAverage,
  wibDayRange,
  wibWeekRange,
} from '../courier-stats.rules';

/** Jam WIB → Date (UTC+7). */
const wib = (iso: string) => new Date(`${iso}+07:00`);

describe('statistik kurir: batas hari & minggu WIB', () => {
  it('hari ini = 00:00 WIB s/d 00:00 WIB besok, juga tepat setelah tengah malam WIB', () => {
    expect(wibDayRange(wib('2026-12-02T00:30:00'))).toEqual({
      from: wib('2026-12-02T00:00:00'),
      to: wib('2026-12-03T00:00:00'),
    });
    // 23.59 WIB (16.59 UTC) masih hari yang sama
    expect(wibDayRange(wib('2026-12-02T23:59:00')).from).toEqual(wib('2026-12-02T00:00:00'));
  });

  it('minggu = Senin–Minggu WIB; Senin & Minggu sendiri masuk minggu yang sama', () => {
    // 2026-12-02 = Rabu
    expect(wibWeekRange(wib('2026-12-02T10:00:00'))).toEqual({
      from: wib('2026-11-30T00:00:00'),
      to: wib('2026-12-07T00:00:00'),
      fromDate: '2026-11-30',
      toDate: '2026-12-06',
    });
    expect(wibWeekRange(wib('2026-11-30T00:00:00')).fromDate).toBe('2026-11-30');
    expect(wibWeekRange(wib('2026-12-06T23:59:00'))).toMatchObject({
      fromDate: '2026-11-30',
      toDate: '2026-12-06',
    });
    // Senin 06.00 WIB = Minggu 23.00 UTC → sudah minggu baru menurut WIB
    expect(wibWeekRange(wib('2026-12-07T06:00:00')).fromDate).toBe('2026-12-07');
  });
});

describe('menit online', () => {
  const day = wibDayRange(wib('2026-12-02T12:00:00'));

  it('irisan sesi dengan hari ini; sesi dari kemarin dipotong 00:00; sesi terbuka sampai sekarang', () => {
    const now = wib('2026-12-02T12:00:00');
    const sessions = [
      // kemarin 22.00 → hari ini 01.30 = 90 menit hari ini
      { startedAt: wib('2026-12-01T22:00:00'), endedAt: wib('2026-12-02T01:30:00') },
      // 08.00 → 09.15 = 75 menit
      { startedAt: wib('2026-12-02T08:00:00'), endedAt: wib('2026-12-02T09:15:00') },
      // masih online sejak 11.20 → 40 menit
      { startedAt: wib('2026-12-02T11:20:00'), endedAt: null },
    ];
    expect(onlineMinutes(sessions, day, now)).toBe(90 + 75 + 40);
  });

  it('sesi di luar hari ini tidak dihitung; detik dibulatkan ke bawah; tidak pernah negatif', () => {
    const now = wib('2026-12-02T12:00:00');
    expect(
      onlineMinutes(
        [
          { startedAt: wib('2026-12-01T08:00:00'), endedAt: wib('2026-12-01T10:00:00') },
          { startedAt: wib('2026-12-02T10:00:00'), endedAt: wib('2026-12-02T10:00:59') },
          // data aneh: selesai sebelum mulai
          { startedAt: wib('2026-12-02T11:00:00'), endedAt: wib('2026-12-02T10:00:00') },
        ],
        day,
        now,
      ),
    ).toBe(0);
    expect(onlineMinutes([], day, now)).toBe(0);
  });

  it('sesi terbuka dibatasi "sekarang", bukan akhir hari', () => {
    const now = wib('2026-12-02T09:30:00');
    const open = [{ startedAt: wib('2026-12-02T09:00:00'), endedAt: null }];
    expect(onlineMinutes(open, day, now)).toBe(30);
  });
});

describe('tingkat penerimaan & rating', () => {
  it('dibulatkan ke persen bulat; null bila belum ada tawaran', () => {
    expect(acceptanceRate(0, 0)).toBeNull();
    expect(acceptanceRate(2, 3)).toBe(67);
    expect(acceptanceRate(5, 5)).toBe(100);
    expect(acceptanceRate(0, 4)).toBe(0);
  });

  it('rata-rata rating 1 desimal; null bila belum ada', () => {
    expect(ratingAverage(0, 0)).toBeNull();
    expect(ratingAverage(14, 3)).toBe(4.7);
    expect(ratingAverage(10, 2)).toBe(5);
  });
});
