import { Inject, Injectable } from '@nestjs/common';
import { mapsConfig, type MapsConfig } from '@/config/maps.config';
import type { LatLng } from '@/common/utils/geo';

export const ROUTES_CLIENT = Symbol('ROUTES_CLIENT');

export interface RouteLeg {
  distanceMeters: number;
  durationSec: number;
  /**
   * Geometri rute: Google encoded polyline (presisi 5, kualitas OVERVIEW bawaan), dari origin ke
   * destination. null bila Google tidak mengirimkannya.
   */
  polyline: string | null;
}

/** Port ke Google Routes API (di-mock di test). null = rute tidak ditemukan. */
export interface RoutesClient {
  computeRoute(origin: LatLng, destination: LatLng): Promise<RouteLeg | null>;
}

const URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const TIMEOUT_MS = 8_000;
/**
 * Hanya field dasar. `routes.polyline.encodedPolyline` bukan pemicu SKU Pro/Enterprise (yang
 * memicu: lalu lintas pada polyline / `extraComputations`, `routingPreference: TRAFFIC_AWARE*`,
 * tol). Catatan: `travelMode: TWO_WHEELER` sendiri sudah tergolong SKU Enterprise.
 */
export const ROUTES_FIELD_MASK =
  'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline';

/** Mode coba berurutan: motor (kurir) → mobil bila motor ditolak / tanpa rute untuk pasangan titik. */
const TRAVEL_MODES = ['TWO_WHEELER', 'DRIVE'] as const;

/** Error Routes API beserta alasan dari Google (mis. PERMISSION_DENIED: IP tidak diizinkan). */
export class RoutesApiError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly googleStatus: string | null,
    readonly detail: string | null,
  ) {
    super(
      `Routes API ${httpStatus}${googleStatus ? ` ${googleStatus}` : ''}${detail ? `: ${detail}` : ''}`,
    );
  }
}

/**
 * Routes API, mode TWO_WHEELER (kurir motor; didukung di Indonesia) dengan cadangan DRIVE.
 * Tanpa routingPreference (TRAFFIC_UNAWARE), polylineQuality/polylineEncoding bawaan (OVERVIEW,
 * ENCODED_POLYLINE). Server key: batasi ke Routes/Geocoding API (pembatasan IP tidak cocok untuk host
 * dengan IP keluar dinamis seperti Render).
 */
@Injectable()
export class GoogleRoutesClient implements RoutesClient {
  constructor(@Inject(mapsConfig.KEY) private readonly cfg: MapsConfig) {}

  async computeRoute(origin: LatLng, destination: LatLng): Promise<RouteLeg | null> {
    let lastError: RoutesApiError | null = null;
    for (const travelMode of TRAVEL_MODES) {
      try {
        const leg = await this.request(origin, destination, travelMode);
        if (leg) return leg;
      } catch (err) {
        // Kunci/izin bermasalah (401/403) tidak akan beres dengan mode lain → langsung lempar.
        if (err instanceof RoutesApiError && (err.httpStatus === 401 || err.httpStatus === 403))
          throw err;
        lastError = err instanceof RoutesApiError ? err : lastError;
        if (!(err instanceof RoutesApiError)) throw err;
      }
    }
    if (lastError) throw lastError;
    return null;
  }

  private async request(
    origin: LatLng,
    destination: LatLng,
    travelMode: (typeof TRAVEL_MODES)[number],
  ): Promise<RouteLeg | null> {
    const point = (p: LatLng) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });
    const res = await fetch(URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-Goog-Api-Key': this.cfg.serverKey,
        'X-Goog-FieldMask': ROUTES_FIELD_MASK,
      },
      body: JSON.stringify({
        origin: point(origin),
        destination: point(destination),
        travelMode,
        languageCode: 'id-ID',
        units: 'METRIC',
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => null)) as {
        error?: { status?: string; message?: string };
      } | null;
      throw new RoutesApiError(
        res.status,
        err?.error?.status ?? null,
        err?.error?.message?.slice(0, 300) ?? null,
      );
    }
    const body = (await res.json()) as {
      routes?: {
        distanceMeters?: number;
        duration?: string;
        polyline?: { encodedPolyline?: string };
      }[];
    };
    const route = body.routes?.[0];
    if (!route?.distanceMeters) return null;
    return {
      distanceMeters: route.distanceMeters,
      durationSec: Number.parseInt(route.duration ?? '0', 10) || 0,
      polyline: route.polyline?.encodedPolyline || null,
    };
  }
}
