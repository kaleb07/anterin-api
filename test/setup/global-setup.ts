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
    const redis = await withRetry('Redis Testcontainers', () =>
      new RedisContainer('redis:7-alpine').start(),
    );
    globalThis.__E2E__ = { redis, createdNeonBranch };

    // Idempoten: migrasi yang sudah diterapkan dilewati.
    const prismaBin = require.resolve('prisma/build/index.js');
    await withRetry('prisma migrate deploy', () => {
      execFileSync(process.execPath, [prismaBin, 'migrate', 'deploy'], {
        env: { ...process.env, DATABASE_URL: pooled, DIRECT_URL: direct },
        stdio: 'pipe',
      });
      return Promise.resolve();
    });

    // Idempoten: ON CONFLICT / UPDATE.
    await withRetry('seed area uji', () => seedTestArea(direct));

    const info: ContainersInfo = { DATABASE_URL: pooled, REDIS_URL: redis.getConnectionUrl() };
    writeFileSync(CONTAINERS_FILE, JSON.stringify(info), { mode: 0o600 });
  } catch (err) {
    // Jest tidak menjalankan globalTeardown bila globalSetup gagal → bersihkan sendiri.
    await globalThis.__E2E__?.redis.stop().catch(() => undefined);
    if (createdNeonBranch) await deleteBranch(createdNeonBranch).catch(() => undefined);
    throw err;
  }
}

const RETRY_ATTEMPTS = 3;

/**
 * Langkah setup yang menyentuh jaringan (Docker/Ryuk, Neon) kadang gagal sesaat di runner CI —
 * mis. `AggregateError` dari Node saat koneksi TCP ke semua alamat (IPv4/IPv6) gagal. Coba ulang
 * dengan jeda, dan cetak rincian error karena Jest hanya menampilkan "[AggregateError]".
 */
async function withRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const detail = describeError(err);
      if (attempt >= RETRY_ATTEMPTS) {
        throw new Error(`${label} gagal setelah ${RETRY_ATTEMPTS} percobaan: ${detail}`, {
          cause: err,
        });
      }
      console.warn(
        `[e2e setup] ${label} gagal (percobaan ${attempt}/${RETRY_ATTEMPTS}): ${detail} — coba lagi`,
      );
      await new Promise((resolve) => setTimeout(resolve, 3_000 * attempt));
    }
  }
}

/**
 * Ringkasan error satu baris, termasuk isi AggregateError & stderr Prisma. Tidak memuat
 * connection string (pesan pg/Prisma hanya menyebut host, bukan kata sandi).
 */
function describeError(err: unknown): string {
  if (err instanceof AggregateError) {
    return `AggregateError [${err.errors.map(describeError).join('; ')}]`;
  }
  if (!(err instanceof Error)) return String(err);
  const e = err as NodeJS.ErrnoException & { address?: string; port?: number; stderr?: Buffer };
  const parts = [e.code, e.message.split('\n')[0]?.slice(0, 300)];
  if (e.address) parts.push(`${e.address}:${e.port ?? ''}`);
  const stderr = e.stderr?.toString().trim();
  if (stderr) parts.push(`stderr: ${stderr.slice(-500)}`);
  return parts.filter(Boolean).join(' ');
}

/** Kotak area uji yang menampung `randomBase()` (+ geseran ≤ 6 km) di partner-helpers. */
export const E2E_AREA = { minLng: 120.98, minLat: -8.61, maxLng: 121.42, maxLat: -8.1 };

/** Kategori menu bawaan (migrasi global_categories), urutan = sort_order. */
const DEFAULT_MENU_CATEGORIES = [
  'Makanan utama',
  'Nasi',
  'Mie & bakso',
  'Camilan',
  'Minuman',
  'Paket hemat',
  'Lainnya',
];

/** Kategori warung bawaan (migrasi partners_catalog), urutan = sort_order. */
const DEFAULT_SHOP_CATEGORIES: [slug: string, name: string][] = [
  ['makanan-berat', 'Makanan berat'],
  ['mie-bakso', 'Mie & bakso'],
  ['kopi-minuman', 'Kopi & minuman'],
  ['jajanan', 'Jajanan'],
  ['ayam-bebek', 'Ayam & bebek'],
  ['sate-bakaran', 'Sate & bakaran'],
  ['roti-kue', 'Roti & kue'],
  ['nasi-goreng', 'Nasi goreng'],
  ['seafood', 'Seafood'],
  ['martabak', 'Martabak'],
];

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
    // Template email/halaman bisa diubah admin di dev (A10). Test membaca OTP & isi email dari
    // template BAWAAN, jadi template warisan dev dihapus (versinya ikut, ON DELETE CASCADE);
    // TemplatesService.onModuleInit membuat ulang template bawaan saat aplikasi test start.
    await client.query(`DELETE FROM templates`);
    // Pengaturan A09 (tarif, komisi, batas top up/tarik, batas waktu) juga bisa diubah admin di dev;
    // test menghitung dengan nilai BAWAAN. Tanpa baris, SettingsService memakai default skemanya.
    await client.query(`DELETE FROM settings`);
    // Kategori menu global bisa diganti nama/dihapus admin di dev; test memilih kategori bawaan
    // menurut nama ("Mie & bakso", "Minuman"). Pastikan 7 kategori bawaan ada, aktif & urutannya
    // bawaan (kategori dev lain tetap ada — masih dirujuk menu warisan dev).
    await client.query(
      `INSERT INTO menu_categories (id, name, sort_order, is_active, created_at, updated_at)
       SELECT 'ce2emcat' || lpad(d.pos::text, 17, '0'), d.name, d.pos, true, now(), now()
       FROM unnest($1::text[]) WITH ORDINALITY AS d(name, pos)
       ON CONFLICT ((lower(name))) DO UPDATE
         SET is_active = true, sort_order = EXCLUDED.sort_order, updated_at = now()`,
      [DEFAULT_MENU_CATEGORIES],
    );
    // Kategori warung juga bisa diganti nama/slug/urutan oleh admin di dev; test memakai slug bawaan
    // ("mie-bakso") & daftar publik bawaan. Di branch ci-*: kategori lain dinonaktifkan dan ditaruh
    // di belakang (masih dirujuk warung dev; nama yang bentrok dengan nama bawaan diberi akhiran),
    // lalu 10 kategori bawaan dipulihkan menurut slug — nama diganti sementara dulu agar pertukaran
    // nama antar-kategori tidak melanggar unique lower(name).
    const slugs = DEFAULT_SHOP_CATEGORIES.map(([slug]) => slug);
    const names = DEFAULT_SHOP_CATEGORIES.map(([, name]) => name);
    await client.query(
      `UPDATE shop_categories
       SET is_active = false, sort_order = sort_order + 1000, updated_at = now(),
           name = CASE WHEN lower(name) = ANY(SELECT lower(n) FROM unnest($2::text[]) n)
                       THEN name || ' (dev)' ELSE name END
       WHERE slug <> ALL($1::text[])`,
      [slugs, names],
    );
    await client.query(
      `UPDATE shop_categories SET name = '__e2e_' || id WHERE slug = ANY($1::text[])`,
      [slugs],
    );
    await client.query(
      `INSERT INTO shop_categories (id, slug, name, sort_order, is_active, created_at, updated_at)
       SELECT 'ce2escat' || lpad(d.pos::text, 17, '0'), d.slug, n.name, d.pos, true, now(), now()
       FROM unnest($1::text[]) WITH ORDINALITY AS d(slug, pos)
       JOIN unnest($2::text[]) WITH ORDINALITY AS n(name, pos) ON n.pos = d.pos
       ON CONFLICT (slug) DO UPDATE
         SET name = EXCLUDED.name, sort_order = EXCLUDED.sort_order, is_active = true,
             updated_at = now()`,
      [slugs, names],
    );
  } finally {
    await client.end();
  }
}
