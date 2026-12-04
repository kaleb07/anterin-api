import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { type LatLng, haversineMeters, roundForCache } from '@/common/utils/geo';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';
import { ROUTES_CLIENT, type RouteLeg, type RoutesClient } from './google-routes.client';

export interface RouteResult extends RouteLeg {
  /** ROUTES_API = dari Google; ESTIMATE = garis lurus × faktor (dev tanpa key / API gagal). */
  source: 'ROUTES_API' | 'ESTIMATE';
}

const CACHE_TTL_SEC = 60;
/** Faktor jalan raya terhadap garis lurus untuk estimasi. */
const DETOUR_FACTOR = 1.3;
/** Kecepatan rata-rata motor dalam kota untuk estimasi durasi (km/jam). */
const AVG_SPEED_KMH = 22;

/**
 * Jarak, durasi & geometri (encoded polyline) rute motor. Hemat kuota Google: cache Redis 60 dtk
 * per pasangan titik yang dibulatkan ±50 m (polyline ikut di-cache). Tanpa API key (dev/test) atau
 * saat API gagal → estimasi garis lurus tanpa geometri (`polyline: null`), ditandai ESTIMATE.
 * Estimasi tidak di-cache: begitu kunci/izin diperbaiki, permintaan berikutnya langsung memakai Google.
 */
@Injectable()
export class MapsService {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Optional() @Inject(ROUTES_CLIENT) private readonly routes: RoutesClient | null,
    @InjectPinoLogger(MapsService.name) private readonly logger: PinoLogger,
  ) {}

  async route(origin: LatLng, destination: LatLng): Promise<RouteResult> {
    if (!this.routes) return this.estimate(origin, destination);

    const key = `maps:route:${roundForCache(origin)}:${roundForCache(destination)}`;
    const cached = await this.redis.get(key);
    if (cached) {
      const hit = JSON.parse(cached) as RouteResult;
      // Entri cache dari versi sebelum polyline ditambahkan.
      return { ...hit, polyline: hit.polyline ?? null };
    }

    try {
      const leg = await this.routes.computeRoute(origin, destination);
      if (!leg) {
        this.logger.warn('Routes API tidak menemukan rute, memakai estimasi');
        return this.estimate(origin, destination);
      }
      const result: RouteResult = { ...leg, source: 'ROUTES_API' };
      await this.redis.set(key, JSON.stringify(result), 'EX', CACHE_TTL_SEC);
      return result;
    } catch (err) {
      // Pesan memuat alasan Google (mis. "Routes API 403 PERMISSION_DENIED: ...") untuk log Render.
      this.logger.warn({ err: (err as Error).message }, 'Routes API gagal, memakai estimasi');
      return this.estimate(origin, destination);
    }
  }

  estimate(origin: LatLng, destination: LatLng): RouteResult {
    const distanceMeters = Math.round(haversineMeters(origin, destination) * DETOUR_FACTOR);
    return {
      distanceMeters,
      durationSec: Math.round((distanceMeters / 1000 / AVG_SPEED_KMH) * 3600),
      polyline: null,
      source: 'ESTIMATE',
    };
  }
}
