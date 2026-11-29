import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { createBranch, deleteBranch } from '../../scripts/neon-branch';
import { CONTAINERS_FILE, type ContainersInfo } from './containers-file';

declare global {
  var __E2E__: { redis: StartedRedisContainer; createdNeonBranch?: string } | undefined;
}

/** Env developer dari `.env` (tidak dimasukkan ke process.env test). */
function devEnv(): Record<string, string | undefined> {
  return existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
}

/** Host endpoint Neon tanpa sufiks `-pooler`, untuk membandingkan branch. */
function endpointHost(url: string | undefined): string | undefined {
  return url ? new URL(url).hostname.replace('-pooler', '') : undefined;
}

/**
 * Database e2e SELALU Neon, dan SELALU branch sementara `ci-*` (task.md 0b: e2e tidak boleh
 * menyentuh branch `dev`). Tidak ada Postgres lokal.
 *  1. CI: branch dibuat step workflow → `E2E_DATABASE_URL` (pooled) + `E2E_DIRECT_URL` (unpooled).
 *  2. Lokal: bila `NEON_API_KEY` + `NEON_PROJECT_ID` ada (env/.env), setup membuat branch
 *     `ci-local-*` dari `dev` dan teardown menghapusnya.
 * Redis tetap Testcontainers. Skema dimigrasi dengan `prisma migrate deploy` ke branch tersebut.
 */
export default async function globalSetup(): Promise<void> {
  const local = devEnv();
  let pooled = process.env.E2E_DATABASE_URL;
  let direct = process.env.E2E_DIRECT_URL;
  let createdNeonBranch: string | undefined;

  if (!pooled) {
    // Jangan assign undefined ke process.env (Node menyimpannya sebagai string "undefined").
    for (const key of ['NEON_API_KEY', 'NEON_PROJECT_ID'] as const) {
      if (!process.env[key] && local[key]) process.env[key] = local[key];
    }
    if (!process.env.NEON_API_KEY || !process.env.NEON_PROJECT_ID) {
      throw new Error(
        'E2E butuh branch Neon ci-*: set E2E_DATABASE_URL (+ E2E_DIRECT_URL), ' +
          'atau NEON_API_KEY + NEON_PROJECT_ID agar branch dibuat otomatis.',
      );
    }
    createdNeonBranch = `ci-local-${Date.now()}-${randomBytes(3).toString('hex')}`;
    const branch = await createBranch(createdNeonBranch);
    pooled = branch.databaseUrl;
    direct = branch.directUrl;
  }

  if (!direct) {
    throw new Error('E2E_DIRECT_URL (unpooled) wajib diisi untuk migrasi branch ci-*.');
  }

  // Pengaman: jangan pernah menjalankan e2e di endpoint yang sama dengan branch dev.
  const devHosts = new Set(
    [local.DATABASE_URL, local.DIRECT_URL].map(endpointHost).filter((h) => h !== undefined),
  );
  const e2eHosts = [pooled, direct].map(endpointHost).filter((h) => h !== undefined);
  if (e2eHosts.some((h) => devHosts.has(h))) {
    throw new Error('E2E_DATABASE_URL menunjuk ke branch dev — e2e hanya boleh di branch ci-*.');
  }

  try {
    const redis = await new RedisContainer('redis:7-alpine').start();
    globalThis.__E2E__ = { redis, createdNeonBranch };

    const prismaBin = require.resolve('prisma/build/index.js');
    execFileSync(process.execPath, [prismaBin, 'migrate', 'deploy'], {
      env: { ...process.env, DATABASE_URL: pooled, DIRECT_URL: direct },
      stdio: 'pipe',
    });

    await seedTestArea(direct);

    const info: ContainersInfo = { DATABASE_URL: pooled, REDIS_URL: redis.getConnectionUrl() };
    writeFileSync(CONTAINERS_FILE, JSON.stringify(info), { mode: 0o600 });
  } catch (err) {
    // Jest tidak menjalankan globalTeardown bila globalSetup gagal → bersihkan sendiri.
    await globalThis.__E2E__?.redis.stop().catch(() => undefined);
    if (createdNeonBranch) await deleteBranch(createdNeonBranch).catch(() => undefined);
    throw err;
  }
}

/** Kotak area uji yang menampung `randomBase()` (+ geseran ≤ 6 km) di partner-helpers. */
export const E2E_AREA = { minLng: 120.98, minLat: -8.61, maxLng: 121.42, maxLat: -8.1 };

/**
 * Sejak Fase 10b pesanan di luar area aktif ditolak. Test memakai titik acak terpencil (Flores) agar
 * tidak bertabrakan dengan data dev, jadi branch `ci-*` diberi satu area aktif "E2E Uji" di sana.
 * Hanya di branch sementara — tidak pernah lewat migrasi.
 */
async function seedTestArea(databaseUrl: string): Promise<void> {
  const { Client } = await import('pg');
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { minLng, minLat, maxLng, maxLat } = E2E_AREA;
    await client.query(
      `INSERT INTO service_areas (id, name, city, active, serves_food, serves_parcel, polygon, area_km2, updated_at)
       VALUES ('ce2eujiarea00000000000001', 'E2E Uji', 'Uji', true, true, true,
               ST_MakeEnvelope($1, $2, $3, $4, 4326),
               round((ST_Area(ST_MakeEnvelope($1, $2, $3, $4, 4326)::geography) / 1e6)::numeric, 2), now())
       ON CONFLICT (name) DO UPDATE SET polygon = EXCLUDED.polygon, active = true, updated_at = now()`,
      [minLng, minLat, maxLng, maxLat],
    );
    // Branch ci-* diturunkan dari `dev`, termasuk datanya (mis. `pnpm db:seed`). Promo platform
    // berlaku untuk SEMUA warung, jadi promo platform warisan dev dimatikan agar test hanya melihat
    // promo yang dibuatnya sendiri.
    await client.query(
      `UPDATE promos SET status = 'INACTIVE', updated_at = now()
       WHERE shop_id IS NULL AND status = 'ACTIVE'`,
    );
  } finally {
    await client.end();
  }
}
