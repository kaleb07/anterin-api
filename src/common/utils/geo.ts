export interface LatLng {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_M = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

/** Jarak garis lurus (meter). */
export function haversineMeters(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

/** Bulatkan koordinat ke grid ~50 m (0,0005°) — untuk kunci cache rute. */
export function roundForCache(p: LatLng): string {
  const r = (x: number) => (Math.round(x / 0.0005) * 0.0005).toFixed(4);
  return `${r(p.lat)},${r(p.lng)}`;
}

const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';

/** Geohash (presisi 7 ≈ sel 153 m × 153 m) — kunci cache cek area (Fase 10b). */
export function encodeGeohash(p: LatLng, precision = 7): string {
  let latLo = -90;
  let latHi = 90;
  let lngLo = -180;
  let lngHi = 180;
  let hash = '';
  let bit = 0;
  let ch = 0;
  let even = true;
  while (hash.length < precision) {
    if (even) {
      const mid = (lngLo + lngHi) / 2;
      if (p.lng >= mid) {
        ch = (ch << 1) | 1;
        lngLo = mid;
      } else {
        ch <<= 1;
        lngHi = mid;
      }
    } else {
      const mid = (latLo + latHi) / 2;
      if (p.lat >= mid) {
        ch = (ch << 1) | 1;
        latLo = mid;
      } else {
        ch <<= 1;
        latHi = mid;
      }
    }
    even = !even;
    if (++bit === 5) {
      hash += BASE32[ch];
      bit = 0;
      ch = 0;
    }
  }
  return hash;
}

/** Batas sel geohash: [minLng, minLat, maxLng, maxLat]. */
export function geohashBounds(hash: string): [number, number, number, number] {
  let latLo = -90;
  let latHi = 90;
  let lngLo = -180;
  let lngHi = 180;
  let even = true;
  for (const c of hash) {
    const v = BASE32.indexOf(c);
    if (v < 0) throw new Error(`Geohash tidak valid: ${hash}`);
    for (let b = 4; b >= 0; b--) {
      const bitSet = (v >> b) & 1;
      if (even) {
        const mid = (lngLo + lngHi) / 2;
        if (bitSet) lngLo = mid;
        else lngHi = mid;
      } else {
        const mid = (latLo + latHi) / 2;
        if (bitSet) latLo = mid;
        else latHi = mid;
      }
      even = !even;
    }
  }
  return [lngLo, latLo, lngHi, latHi];
}
