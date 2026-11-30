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

/**
 * Routes API, mode TWO_WHEELER (kurir motor; didukung di Indonesia). Tanpa routingPreference
 * (TRAFFIC_UNAWARE), polylineQuality/polylineEncoding bawaan (OVERVIEW, ENCODED_POLYLINE).
 * Server key dibatasi IP + Routes/Geocoding.
 */
@Injectable()
export class GoogleRoutesClient implements RoutesClient {
  constructor(@Inject(mapsConfig.KEY) private readonly cfg: MapsConfig) {}

  async computeRoute(origin: LatLng, destination: LatLng): Promise<RouteLeg | null> {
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
        travelMode: 'TWO_WHEELER',
        languageCode: 'id-ID',
        units: 'METRIC',
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Routes API ${res.status}`);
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
