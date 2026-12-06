import { Injectable } from '@nestjs/common';
import { newId } from '@/common/utils/id';
import { DAY_MS, toWibDate } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { Prisma } from '@/infrastructure/prisma/generated/client';
import type { ShopHours } from '@/infrastructure/prisma/generated/client';
import type { DayHours, Holiday } from './opening-hours';

type Tx = Prisma.TransactionClient;

export interface NearbyRow {
  id: string;
  name: string;
  op_status: 'OPEN' | 'CLOSED' | 'BREAK';
  manual_open_at: Date | null;
  /** "Siap dalam" bawaan warung (menit) – estimasi tiba di kartu. */
  default_prep_minutes: number;
  is_active: boolean;
  rating_sum: number;
  rating_count: number;
  distance_m: number;
  banner_public_id: string | null;
  banner_version: number | null;
}

export interface NearbyFilter {
  lat: number;
  lng: number;
  radiusM: number;
  categorySlug?: string;
  /** Salah satu dari kategori warung ini (slug). */
  categorySlugs?: string[];
  /** Punya menu (belum dihapus) di salah satu kategori menu global ini. */
  menuCategoryIds?: string[];
  minRating?: number;
  /** Rentang bintang 1–5: rata-rata di [n, n+1) (5 = tepat 5,0). */
  ratingBand?: number;
  q?: string;
  favoritesOf?: string;
  limit: number;
}

export interface BestSellerFilter {
  lat: number;
  lng: number;
  radiusM: number;
  /** Awal jendela hitung (pesanan dengan `delivered_at >= since`). */
  since: Date;
  limit: number;
}

export interface BestSellerShopRow extends NearbyRow {
  /** Jumlah pesanan DELIVERED dalam jendela. */
  sold_count: number;
}

export interface BestSellerMenuRow {
  id: string;
  shop_id: string;
  name: string;
  price: number;
  is_available: boolean;
  is_recommended: boolean;
  photo_public_id: string | null;
  photo_version: number | null;
  /** Σ qty baris pesanan DELIVERED dalam jendela (baris yang dihapus tidak dihitung). */
  sold_count: number;
  shop_name: string;
  shop_op_status: 'OPEN' | 'CLOSED' | 'BREAK';
  shop_manual_open_at: Date | null;
  shop_is_active: boolean;
  shop_rating_sum: number;
  shop_rating_count: number;
  distance_m: number;
}

export interface PickupRow {
  id: string;
  ownerId: string;
  name: string;
  address: string;
  phone: string | null;
  lat: number;
  lng: number;
}

/** Status pesanan yang dihitung untuk batas "maks. pesanan berjalan" (busy). */
export const CAPACITY_STATUSES = ['PENDING_MERCHANT', 'ACCEPTED', 'COOKING'] as const;

/** Data operasional warung untuk menghitung `openState` (istirahat berbatas, libur, ramai). */
export interface ShopOperational {
  breakUntil: Date | null;
  /** Pesanan berjalan ≥ maxActiveOrders → checkout baru ditolak 409 SHOP_BUSY. */
  busy: boolean;
  /** Hari libur mulai kemarin (WIB), urut tanggal. */
  holidays: Holiday[];
}

/** Kolom DATE (Prisma: Date 00:00 UTC) ↔ "YYYY-MM-DD". */
export const dateOnly = (d: Date): string => d.toISOString().slice(0, 10);
export const toDateColumn = (date: string): Date => new Date(`${date}T00:00:00.000Z`);

/** Escape wildcard ILIKE agar input user diperlakukan sebagai teks biasa. */
export function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

@Injectable()
export class ShopsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async insert(
    ownerId: string,
    d: {
      name: string;
      address: string;
      phone?: string | null;
      description?: string | null;
      lat: number;
      lng: number;
    },
    tx: Tx,
  ): Promise<string> {
    const id = newId();
    await tx.$executeRaw`
      INSERT INTO shops (id, owner_id, name, address, phone, description, location, updated_at)
      VALUES (${id}, ${ownerId}, ${d.name}, ${d.address}, ${d.phone ?? null}, ${d.description ?? null},
              ST_SetSRID(ST_MakePoint(${d.lng}, ${d.lat}), 4326)::geography, now())`;
    return id;
  }

  async updateLocation(shopId: string, lat: number, lng: number, tx: Tx): Promise<void> {
    await tx.$executeRaw`
      UPDATE shops SET location = ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography, updated_at = now()
      WHERE id = ${shopId}`;
  }

  async location(shopId: string): Promise<{ lat: number; lng: number }> {
    const rows = await this.prisma.$queryRaw<{ lat: number; lng: number }[]>`
      SELECT ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng FROM shops WHERE id = ${shopId}`;
    return { lat: Number(rows[0]?.lat), lng: Number(rows[0]?.lng) };
  }

  /** Pemilik, alamat & koordinat banyak warung dalam satu kueri (daftar pesanan, tanpa N+1). */
  async pickupRows(shopIds: string[]): Promise<PickupRow[]> {
    if (!shopIds.length) return [];
    const rows = await this.prisma.$queryRaw<PickupRow[]>`
      SELECT id, owner_id AS "ownerId", name, address, phone,
             ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng
      FROM shops WHERE id IN (${Prisma.join(shopIds)})`;
    return rows.map((r) => ({ ...r, lat: Number(r.lat), lng: Number(r.lng) }));
  }

  async distanceM(shopId: string, lat: number, lng: number): Promise<number | null> {
    const rows = await this.prisma.$queryRaw<{ d: number }[]>`
      SELECT ST_Distance(location, ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography) AS d
      FROM shops WHERE id = ${shopId}`;
    return rows[0] ? Number(rows[0].d) : null;
  }

  /**
   * Id kategori warung dari slug yang boleh dipilih: kategori AKTIF, atau yang sudah terpasang di
   * `shopId` (kategori yang dinonaktifkan admin boleh dipertahankan warung lama). Panjang hasil < input
   * berarti ada slug tak dikenal / nonaktif.
   */
  async selectableCategoryIdsBySlugs(slugs: string[], shopId: string | null): Promise<string[]> {
    const rows = await this.prisma.shopCategory.findMany({
      where: {
        slug: { in: slugs },
        OR: [{ isActive: true }, ...(shopId ? [{ shops: { some: { shopId } } }] : [])],
      },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  async setCategories(shopId: string, categoryIds: string[], tx: Tx): Promise<void> {
    await tx.shopCategoryOnShop.deleteMany({ where: { shopId } });
    await tx.shopCategoryOnShop.createMany({
      data: categoryIds.map((categoryId) => ({ shopId, categoryId })),
    });
  }

  async setHours(shopId: string, hours: DayHours[], tx: Tx): Promise<void> {
    await tx.shopHours.deleteMany({ where: { shopId } });
    if (hours.length) await tx.shopHours.createMany({ data: hours.map((h) => ({ shopId, ...h })) });
  }

  hoursFor(shopIds: string[]): Promise<ShopHours[]> {
    return this.prisma.shopHours.findMany({
      where: { shopId: { in: shopIds } },
      orderBy: { dayOfWeek: 'asc' },
    });
  }

  /**
   * Istirahat berbatas, status ramai & hari libur (mulai kemarin WIB — sisa jadwal semalam) untuk
   * banyak warung: satu kueri ringkas + satu kueri hari libur (tanpa N+1).
   */
  async operationalFor(
    shopIds: string[],
    now: Date = new Date(),
  ): Promise<Map<string, ShopOperational>> {
    const ids = [...new Set(shopIds)];
    if (!ids.length) return new Map();
    const statuses = Prisma.raw(CAPACITY_STATUSES.map((st) => `'${st}'`).join(', '));
    const [rows, holidays] = await Promise.all([
      this.prisma.$queryRaw<{ id: string; break_until: Date | null; busy: boolean }[]>`
        SELECT s.id, s.break_until,
               (s.max_active_orders IS NOT NULL AND (
                 SELECT count(*) FROM orders o
                 WHERE o.shop_id = s.id AND o.status IN (${statuses})
               ) >= s.max_active_orders) AS busy
        FROM shops s WHERE s.id IN (${Prisma.join(ids)})`,
      this.prisma.shopHoliday.findMany({
        where: {
          shopId: { in: ids },
          date: { gte: toDateColumn(toWibDate(new Date(now.getTime() - DAY_MS))) },
        },
        orderBy: { date: 'asc' },
        select: { shopId: true, date: true, closesEarlyMinute: true },
      }),
    ]);
    const map = new Map<string, ShopOperational>(
      rows.map((r) => [r.id, { breakUntil: r.break_until, busy: !!r.busy, holidays: [] }]),
    );
    for (const h of holidays) {
      map
        .get(h.shopId)
        ?.holidays.push({ date: dateOnly(h.date), closeMinute: h.closesEarlyMinute });
    }
    return map;
  }

  async categoriesFor(shopIds: string[]): Promise<Map<string, { slug: string; name: string }[]>> {
    const rows = await this.prisma.shopCategoryOnShop.findMany({
      where: { shopId: { in: shopIds } },
      include: { category: true },
      orderBy: { category: { sortOrder: 'asc' } },
    });
    const map = new Map<string, { slug: string; name: string }[]>();
    for (const r of rows) {
      const list = map.get(r.shopId) ?? [];
      list.push({ slug: r.category.slug, name: r.category.name });
      map.set(r.shopId, list);
    }
    return map;
  }

  async favoriteIds(userId: string, shopIds: string[]): Promise<Set<string>> {
    const rows = await this.prisma.favoriteShop.findMany({
      where: { userId, shopId: { in: shopIds } },
      select: { shopId: true },
    });
    return new Set(rows.map((r) => r.shopId));
  }

  /**
   * Warung aktif dalam radius (PostGIS `ST_DWithin` pada geography → meter, memakai indeks GiST),
   * urut jarak. Semua nilai dari user lewat parameter (tidak ada string concat SQL).
   */
  searchNearby(f: NearbyFilter): Promise<NearbyRow[]> {
    const point = Prisma.sql`ST_SetSRID(ST_MakePoint(${f.lng}, ${f.lat}), 4326)::geography`;
    const conditions: Prisma.Sql[] = [
      Prisma.sql`s.is_active`,
      Prisma.sql`ST_DWithin(s.location, ${point}, ${f.radiusM})`,
    ];
    if (f.categorySlug) {
      conditions.push(Prisma.sql`EXISTS (
        SELECT 1 FROM shop_categories_on_shops sc JOIN shop_categories c ON c.id = sc.category_id
        WHERE sc.shop_id = s.id AND c.slug = ${f.categorySlug})`);
    }
    if (f.categorySlugs?.length) {
      conditions.push(Prisma.sql`EXISTS (
        SELECT 1 FROM shop_categories_on_shops sc JOIN shop_categories c ON c.id = sc.category_id
        WHERE sc.shop_id = s.id AND c.slug = ANY(${f.categorySlugs}::text[]))`);
    }
    if (f.menuCategoryIds?.length) {
      conditions.push(Prisma.sql`EXISTS (
        SELECT 1 FROM menu_items m
        WHERE m.shop_id = s.id AND m.deleted_at IS NULL
          AND m.category_id = ANY(${f.menuCategoryIds}::text[]))`);
    }
    if (f.ratingBand !== undefined) {
      // rata-rata = rating_sum / rating_count; dibandingkan tanpa pembagian (bilangan bulat).
      conditions.push(
        f.ratingBand >= 5
          ? Prisma.sql`s.rating_count > 0 AND s.rating_sum >= 5 * s.rating_count`
          : Prisma.sql`s.rating_count > 0
              AND s.rating_sum >= ${f.ratingBand}::int * s.rating_count
              AND s.rating_sum < (${f.ratingBand}::int + 1) * s.rating_count`,
      );
    }
    if (f.minRating !== undefined) {
      // Cast wajib: parameter dikirim tanpa tipe, jadi tanpa ::numeric Postgres menebak integer
      // (dari rating_count) dan 3.5 / 4.5 gagal di-parse → 500.
      conditions.push(
        Prisma.sql`s.rating_count > 0 AND s.rating_sum >= ${f.minRating}::numeric * s.rating_count`,
      );
    }
    if (f.q) {
      const pattern = likePattern(f.q);
      conditions.push(Prisma.sql`(s.name ILIKE ${pattern} OR EXISTS (
        SELECT 1 FROM menu_items m WHERE m.shop_id = s.id AND m.deleted_at IS NULL AND m.name ILIKE ${pattern}))`);
    }
    if (f.favoritesOf) {
      conditions.push(Prisma.sql`EXISTS (
        SELECT 1 FROM favorite_shops fs WHERE fs.shop_id = s.id AND fs.user_id = ${f.favoritesOf})`);
    }
    return this.prisma.$queryRaw<NearbyRow[]>`
      SELECT s.id, s.name, s.op_status, s.manual_open_at, s.default_prep_minutes, s.is_active,
             s.rating_sum, s.rating_count,
             ST_Distance(s.location, ${point}) AS distance_m,
             b.public_id AS banner_public_id, b.version AS banner_version
      FROM shops s
      LEFT JOIN uploaded_assets b ON b.id = s.banner_asset_id
      WHERE ${Prisma.join(conditions, ' AND ')}
      ORDER BY distance_m ASC
      LIMIT ${f.limit}`;
  }

  /** CTE `near`: warung aktif dalam radius (ST_DWithin, indeks GiST) + jarak & rata-rata rating. */
  private nearCte(f: BestSellerFilter): Prisma.Sql {
    const point = Prisma.sql`ST_SetSRID(ST_MakePoint(${f.lng}, ${f.lat}), 4326)::geography`;
    return Prisma.sql`near AS (
      SELECT s.id, s.name, s.op_status, s.manual_open_at, s.default_prep_minutes, s.is_active,
             s.rating_sum, s.rating_count, s.banner_asset_id,
             ST_Distance(s.location, ${point}) AS distance_m,
             CASE WHEN s.rating_count > 0 THEN s.rating_sum::float8 / s.rating_count END AS rating_avg
      FROM shops s
      WHERE s.is_active AND ST_DWithin(s.location, ${point}, ${f.radiusM})
    )`;
  }

  /**
   * "Pilihan terlaris – Warung" (01): warung terdekat + jumlah pesanan DELIVERED dalam jendela.
   * Urut terjual → rating (null di akhir) → jarak; warung tanpa penjualan ikut sebagai cadangan.
   */
  bestSellerShops(f: BestSellerFilter): Promise<BestSellerShopRow[]> {
    return this.prisma.$queryRaw<BestSellerShopRow[]>`
      WITH ${this.nearCte(f)},
      sold AS (
        SELECT o.shop_id, COUNT(*)::int AS sold
        FROM orders o
        JOIN near n ON n.id = o.shop_id
        WHERE o.status = 'DELIVERED' AND o.delivered_at >= ${f.since}
        GROUP BY o.shop_id
      )
      SELECT n.id, n.name, n.op_status, n.manual_open_at, n.default_prep_minutes, n.is_active,
             n.rating_sum, n.rating_count, n.distance_m,
             b.public_id AS banner_public_id, b.version AS banner_version,
             COALESCE(sold.sold, 0)::int AS sold_count
      FROM near n
      LEFT JOIN sold ON sold.shop_id = n.id
      LEFT JOIN uploaded_assets b ON b.id = n.banner_asset_id
      ORDER BY sold_count DESC, n.rating_avg DESC NULLS LAST, n.distance_m ASC
      LIMIT ${f.limit}`;
  }

  /**
   * "Pilihan terlaris – Menu" (01): menu (belum dihapus) warung terdekat + Σ qty terjual dalam
   * jendela. Mengambil ≤ `limit` menu terlaris DAN ≤ `limit` cadangan (terjual 0: rekomendasi →
   * rating → jarak); penggabungan akhir di `rankBestSellers`.
   */
  bestSellerMenuItems(f: BestSellerFilter): Promise<BestSellerMenuRow[]> {
    return this.prisma.$queryRaw<BestSellerMenuRow[]>`
      WITH ${this.nearCte(f)},
      sold AS (
        SELECT oi.menu_item_id, SUM(oi.qty)::int AS sold
        FROM orders o
        JOIN near n ON n.id = o.shop_id
        JOIN order_items oi ON oi.order_id = o.id
        WHERE o.status = 'DELIVERED' AND o.delivered_at >= ${f.since} AND oi.removed_at IS NULL
        GROUP BY oi.menu_item_id
      ),
      cand AS (
        SELECT m.id, m.shop_id, m.name, m.price, m.is_available, m.is_recommended,
               m.photo_asset_id, m.sort_order, COALESCE(sold.sold, 0)::int AS sold_count,
               n.name AS shop_name, n.op_status AS shop_op_status,
               n.manual_open_at AS shop_manual_open_at, n.is_active AS shop_is_active,
               n.rating_sum AS shop_rating_sum, n.rating_count AS shop_rating_count,
               n.rating_avg, n.distance_m
        FROM menu_items m
        JOIN near n ON n.id = m.shop_id
        LEFT JOIN sold ON sold.menu_item_id = m.id
        WHERE m.deleted_at IS NULL
      ),
      picked AS (
        (SELECT * FROM cand WHERE sold_count > 0
         ORDER BY sold_count DESC, rating_avg DESC NULLS LAST, distance_m ASC
         LIMIT ${f.limit})
        UNION ALL
        (SELECT * FROM cand WHERE sold_count = 0
         ORDER BY is_recommended DESC, rating_avg DESC NULLS LAST, distance_m ASC, sort_order ASC
         LIMIT ${f.limit})
      )
      SELECT p.id, p.shop_id, p.name, p.price, p.is_available, p.is_recommended, p.sold_count,
             p.shop_name, p.shop_op_status, p.shop_manual_open_at, p.shop_is_active,
             p.shop_rating_sum,
             p.shop_rating_count, p.distance_m,
             a.public_id AS photo_public_id, a.version AS photo_version
      FROM picked p
      LEFT JOIN uploaded_assets a ON a.id = p.photo_asset_id`;
  }
}
