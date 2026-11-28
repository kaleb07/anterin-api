import { encodeGeohash, geohashBounds } from '@/common/utils/geo';
import { hhmm, hoursToday, isAreaOpen, nextAreaOpening, parseHhmm } from '../area-hours';

// Rabu 26 Nov 2026, 12.45 WIB = 05.45 UTC
const WED_1245 = new Date('2026-11-26T05:45:00Z');
const WEEKDAYS_8_21 = [{ days: [1, 2, 3, 4, 5], openMinute: 8 * 60, closeMinute: 21 * 60 }];

describe('jam operasional area', () => {
  it('tanpa jadwal = buka 24 jam', () => {
    expect(isAreaOpen([], WED_1245)).toBe(true);
    expect(nextAreaOpening([], WED_1245)).toBeNull();
    expect(hoursToday([], WED_1245)).toBeNull();
  });

  it('buka/tutup menurut WIB', () => {
    expect(isAreaOpen(WEEKDAYS_8_21, WED_1245)).toBe(true);
    expect(isAreaOpen(WEEKDAYS_8_21, new Date('2026-11-26T14:00:00Z'))).toBe(false); // 21.00 WIB tepat → tutup
    expect(isAreaOpen(WEEKDAYS_8_21, new Date('2026-11-29T05:45:00Z'))).toBe(false); // Minggu
  });

  it('waktu buka berikutnya', () => {
    // Rabu 22.00 WIB → Kamis 08.00 WIB (01.00 UTC)
    expect(nextAreaOpening(WEEKDAYS_8_21, new Date('2026-11-26T15:00:00Z'))?.toISOString()).toBe(
      '2026-11-27T01:00:00.000Z',
    );
    // Sabtu siang → Senin 08.00 WIB
    expect(nextAreaOpening(WEEKDAYS_8_21, new Date('2026-11-28T05:00:00Z'))?.toISOString()).toBe(
      '2026-11-30T01:00:00.000Z',
    );
    // Rabu 06.00 WIB → hari ini 08.00
    expect(nextAreaOpening(WEEKDAYS_8_21, new Date('2026-11-25T23:00:00Z'))?.toISOString()).toBe(
      '2026-11-26T01:00:00.000Z',
    );
    expect(nextAreaOpening(WEEKDAYS_8_21, WED_1245)).toBeNull(); // sedang buka
  });

  it('format jam', () => {
    expect(hoursToday(WEEKDAYS_8_21, WED_1245)).toEqual([{ open: '08:00', close: '21:00' }]);
    expect(hhmm(1440)).toBe('24:00');
    expect(parseHhmm('08:30')).toBe(510);
    expect(parseHhmm('24:00')).toBe(1440);
    expect(parseHhmm('25:00')).toBeNull();
  });
});

describe('geohash', () => {
  it('kode & batas sel presisi 7', () => {
    const p = { lat: -6.8915, lng: 107.6107 };
    const h = encodeGeohash(p);
    expect(h).toHaveLength(7);
    const [minLng, minLat, maxLng, maxLat] = geohashBounds(h);
    expect(p.lng).toBeGreaterThanOrEqual(minLng);
    expect(p.lng).toBeLessThan(maxLng);
    expect(p.lat).toBeGreaterThanOrEqual(minLat);
    expect(p.lat).toBeLessThan(maxLat);
    expect(maxLng - minLng).toBeLessThan(0.0015);
    expect(encodeGeohash({ lat: 57.64911, lng: 10.40744 }, 11)).toBe('u4pruydqqvj'); // contoh referensi
  });
});
