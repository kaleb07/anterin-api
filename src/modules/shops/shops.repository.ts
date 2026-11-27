import { Injectable } from '@nestjs/common';
import { newId } from '@/common/utils/id';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { Prisma } from '@/infrastructure/prisma/generated/client';
import type { ShopHours } from '@/infrastructure/prisma/generated/client';
import type { DayHours } from './opening-hours';

type Tx = Prisma.TransactionClient;

export interface NearbyRow {
  id: string;
  name: string;
  op_status: 'OPEN' | 'CLOSED' | 'BREAK';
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
  minRating?: number;
  q?: string;
  favoritesOf?: string;
  limit: number;
}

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

  async distanceM(shopId: string, lat: number, lng: number): Promise<number | null> {
    const rows = await this.prisma.$queryRaw<{ d: number }[]>`
      SELECT ST_Distance(location, ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography) AS d
      FROM shops WHERE id = ${shopId}`;
    return rows[0] ? Number(rows[0].d) : null;
  }

  /** Id kategori dari slug; panjang hasil < input berarti ada slug tak dikenal. */
  async categoryIdsBySlugs(slugs: string[]): Promise<string[]> {
    const rows = await this.prisma.shopCategory.findMany({
      where: { slug: { in: slugs } },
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
    if (f.minRating !== undefined) {
      conditions.push(
        Prisma.sql`s.rating_count > 0 AND s.rating_sum >= ${f.minRating} * s.rating_count`,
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
      SELECT s.id, s.name, s.op_status, s.is_active, s.rating_sum, s.rating_count,
             ST_Distance(s.location, ${point}) AS distance_m,
             b.public_id AS banner_public_id, b.version AS banner_version
      FROM shops s
      LEFT JOIN uploaded_assets b ON b.id = s.banner_asset_id
      WHERE ${Prisma.join(conditions, ' AND ')}
      ORDER BY distance_m ASC
      LIMIT ${f.limit}`;
  }
}
