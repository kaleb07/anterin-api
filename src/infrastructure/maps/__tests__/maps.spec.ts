import type { Redis } from 'ioredis';
import type { PinoLogger } from 'nestjs-pino';
import {
  GoogleRoutesClient,
  ROUTES_FIELD_MASK,
  type RouteLeg,
  type RoutesClient,
} from '../google-routes.client';
import { MapsService } from '../maps.service';

const A = { lat: -6.8912, lng: 107.6172 };
const B = { lat: -6.8871, lng: 107.5882 };

class FakeRedis {
  data = new Map<string, string>();
  ttl = new Map<string, number>();
  get(key: string): Promise<string | null> {
    return Promise.resolve(this.data.get(key) ?? null);
  }
  set(key: string, value: string, _ex: 'EX', sec: number): Promise<'OK'> {
    this.data.set(key, value);
    this.ttl.set(key, sec);
    return Promise.resolve('OK');
  }
}

const logger = { warn: jest.fn() } as unknown as PinoLogger;

describe('GoogleRoutesClient', () => {
  const client = new GoogleRoutesClient({ serverKey: 'k' });
  let fetchSpy: jest.SpyInstance;

  const respond = (body: unknown, status = 200) =>
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );

  beforeEach(() => {
    fetchSpy = jest.spyOn(global, 'fetch');
  });
  afterEach(() => fetchSpy.mockRestore());

  it('field mask dasar + encoded polyline; tanpa fitur lalu lintas / kualitas polyline tambahan', async () => {
    respond({
      routes: [
        { distanceMeters: 3_400, duration: '545s', polyline: { encodedPolyline: '_p~iF~ps|U' } },
      ],
    });
    const leg = await client.computeRoute(A, B);
    expect(leg).toEqual({ distanceMeters: 3_400, durationSec: 545, polyline: '_p~iF~ps|U' });

    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Goog-FieldMask']).toBe(ROUTES_FIELD_MASK);
    expect(ROUTES_FIELD_MASK.split(',')).toEqual([
      'routes.distanceMeters',
      'routes.duration',
      'routes.polyline.encodedPolyline',
    ]);
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    // Pemicu SKU lebih mahal tidak dipakai.
    for (const k of [
      'routingPreference',
      'extraComputations',
      'polylineQuality',
      'departureTime',
    ]) {
      expect(body).not.toHaveProperty(k);
    }
  });

  it('polyline tidak dikirim → null; tanpa rute → null; HTTP gagal → throw', async () => {
    respond({ routes: [{ distanceMeters: 900, duration: '120s' }] });
    expect(await client.computeRoute(A, B)).toEqual({
      distanceMeters: 900,
      durationSec: 120,
      polyline: null,
    });
    // Tanpa rute untuk motor maupun mobil → null.
    respond({});
    respond({});
    expect(await client.computeRoute(A, B)).toBeNull();
    respond({ error: {} }, 403);
    await expect(client.computeRoute(A, B)).rejects.toThrow('Routes API 403');
  });

  it('motor tanpa rute → coba mode mobil (DRIVE)', async () => {
    respond({});
    respond({
      routes: [{ distanceMeters: 1_200, duration: '200s', polyline: { encodedPolyline: 'car' } }],
    });
    expect(await client.computeRoute(A, B)).toMatchObject({ polyline: 'car' });
    const modes = fetchSpy.mock.calls.map(
      ([, init]) =>
        (JSON.parse((init as RequestInit).body as string) as { travelMode: string }).travelMode,
    );
    expect(modes).toEqual(['TWO_WHEELER', 'DRIVE']);
  });

  it('400 untuk motor → coba mobil; 403 (izin/kunci) → langsung gagal dengan alasan Google', async () => {
    respond({ error: { status: 'INVALID_ARGUMENT', message: 'mode tidak didukung' } }, 400);
    respond({
      routes: [{ distanceMeters: 800, duration: '90s', polyline: { encodedPolyline: 'p' } }],
    });
    expect(await client.computeRoute(A, B)).toMatchObject({ polyline: 'p' });

    fetchSpy.mockClear();
    respond(
      { error: { status: 'PERMISSION_DENIED', message: 'IP address is not authorized' } },
      403,
    );
    await expect(client.computeRoute(A, B)).rejects.toThrow(
      'Routes API 403 PERMISSION_DENIED: IP address is not authorized',
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('MapsService', () => {
  const leg: RouteLeg = { distanceMeters: 3_400, durationSec: 545, polyline: 'abc' };

  it('hasil Routes API (termasuk polyline) di-cache 60 dtk', async () => {
    const redis = new FakeRedis();
    const routes: RoutesClient = { computeRoute: jest.fn().mockResolvedValue(leg) };
    const maps = new MapsService(redis as unknown as Redis, routes, logger);

    const first = await maps.route(A, B);
    expect(first).toEqual({ ...leg, source: 'ROUTES_API' });
    expect(await maps.route(A, B)).toEqual(first);
    expect(routes.computeRoute).toHaveBeenCalledTimes(1);
    expect([...redis.ttl.values()]).toEqual([60]);
  });

  it('entri cache lama tanpa polyline → polyline null', async () => {
    const redis = new FakeRedis();
    const routes: RoutesClient = { computeRoute: jest.fn().mockResolvedValue(leg) };
    const maps = new MapsService(redis as unknown as Redis, routes, logger);
    await maps.route(A, B); // mengisi key cache (hasil Google)
    const key = [...redis.data.keys()][0];
    redis.data.set(
      key,
      JSON.stringify({ distanceMeters: 1, durationSec: 2, source: 'ROUTES_API' }),
    );
    expect((await maps.route(A, B)).polyline).toBeNull();
  });

  it('tanpa API key, rute tidak ditemukan, atau API gagal → ESTIMATE dengan polyline null', async () => {
    const redis = new FakeRedis();
    const noKey = new MapsService(redis as unknown as Redis, null, logger);
    expect(await noKey.route(A, B)).toMatchObject({ source: 'ESTIMATE', polyline: null });

    const notFound = new MapsService(
      redis as unknown as Redis,
      { computeRoute: jest.fn().mockResolvedValue(null) },
      logger,
    );
    expect(await notFound.route(A, B)).toMatchObject({ source: 'ESTIMATE', polyline: null });

    const failing = new MapsService(
      new FakeRedis() as unknown as Redis,
      { computeRoute: jest.fn().mockRejectedValue(new Error('Routes API 500')) },
      logger,
    );
    const est = await failing.route(A, B);
    expect(est).toMatchObject({ source: 'ESTIMATE', polyline: null });
    expect(est.distanceMeters).toBeGreaterThan(0);
  });

  it('estimasi tidak di-cache: setelah kunci diperbaiki, permintaan berikutnya memakai Google', async () => {
    const redis = new FakeRedis();
    const computeRoute = jest
      .fn()
      .mockRejectedValueOnce(new Error('Routes API 403 PERMISSION_DENIED'))
      .mockResolvedValueOnce(leg);
    const maps = new MapsService(redis as unknown as Redis, { computeRoute }, logger);
    expect(await maps.route(A, B)).toMatchObject({ source: 'ESTIMATE' });
    expect(redis.data.size).toBe(0);
    expect(await maps.route(A, B)).toMatchObject({ source: 'ROUTES_API', polyline: 'abc' });
  });
});
