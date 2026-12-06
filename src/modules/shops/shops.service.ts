import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { paginate } from '@/common/dto/pagination.dto';
import { toWibDate } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type {
  MenuItem,
  Prisma,
  Shop,
  ShopHours,
  UploadedAsset,
} from '@/infrastructure/prisma/generated/client';
import type { ShopOperationalStatus } from '@/infrastructure/prisma/generated/enums';
import { type PromoRule, liveCheck } from '@/modules/pricing/promo-rules';
import { PromoRulesReadService } from '@/modules/promos/promo-rules-read.service';
import { UploadsService } from '@/modules/uploads/uploads.service';
import type {
  ListShopsQueryDto,
  ShopHoursDto,
  UpdateShopProfileDto,
  UpsertShopDto,
} from './dto/shop.dto';
import type {
  MenuCategoryResponse,
  ShopCategoryOptionResponse,
  MenuItemResponse,
  MerchantShopResponse,
  OpenStateResponse,
  ShopDetailResponse,
  ShopHolidayResponse,
  ShopSettingsResponse,
  ShopListItemResponse,
  ShopPromoSummaryResponse,
  ShopListResponse,
} from './dto/shop.response';
import { CATEGORY_IMAGE_WIDTH, type CategoryRef, groupMenuByCategory } from './category-rules';
import {
  type DayHours,
  type ShopOpenInput,
  computeOpenState,
  formatHHmm,
  parseHHmm,
} from './opening-hours';
import {
  CAPACITY_STATUSES,
  type NearbyRow,
  type ShopOperational,
  ShopsRepository,
  dateOnly,
  toDateColumn,
} from './shops.repository';

const MAX_SCAN = 300;
/** Hari libur yang ikut di respons merchant (M10). */
const MERCHANT_HOLIDAYS = 10;

/** Lebar thumbnail foto profil warung (avatar 300×300 asli). */
const SHOP_LOGO_WIDTH = 160;

type ShopWithMedia = Shop & { banner: UploadedAsset | null };
type ItemWithPhoto = MenuItem & { photo: UploadedAsset | null };
type SpecialPrices = Map<string, { price: number; title: string; endsAt: Date }>;

/** Data jemput warung untuk pesanan: pemilik (penerima hasil), nama, alamat, titik. */
export interface PickupInfo {
  ownerId: string;
  name: string;
  address: string;
  /** Telepon warung (tombol telepon kurir). */
  phone: string | null;
  location: { lat: number; lng: number };
}

/** Rating warung untuk respons: rata-rata dibulatkan 1 desimal (null bila belum ada ulasan). */
export const shopRating = (sum: number, count: number) => ({
  average: count > 0 ? Math.round((sum / count) * 10) / 10 : null,
  count,
});

/** Jarak (meter) → km dibulatkan 0,1 seperti kartu warung (02). */
export const roundKm = (meters: number) => Math.round(Number(meters) / 100) / 10;

/** Perkiraan perjalanan dari jarak garis lurus (sama dengan estimasi cadangan MapsService). */
const DETOUR_FACTOR = 1.3;
const AVG_SPEED_KMH = 22;
/** Jumlah menu cuplikan per warung di daftar /jelajahi. */
export const MENU_PREVIEW_LIMIT = 10;

/** Estimasi tiba (menit) di kartu warung: siap bawaan + perjalanan perkiraan, dibulatkan ke atas. */
export const etaMinutesOf = (distanceM: number, prepMinutes: number): number =>
  prepMinutes +
  Math.max(1, Math.ceil(((Number(distanceM) * DETOUR_FACTOR) / 1000 / AVG_SPEED_KMH) * 60));

/** Promo keranjang (persen / nominal) yang berlaku untuk satu warung → ringkasan "Diskon untukmu". */
export function promoSummariesOf(
  shopId: string,
  livePromos: PromoRule[],
): ShopPromoSummaryResponse[] {
  return livePromos
    .filter((p) => p.shopId === shopId && (p.type === 'PCT' || p.type === 'NOMINAL'))
    .map((p) => ({
      id: p.id,
      title: p.title,
      type: p.type as 'PCT' | 'NOMINAL',
      percent: p.percent,
      amount: p.amount,
      maxDiscount: p.maxDiscount,
      minSubtotal: p.minSubtotal,
      scope: p.scope,
      stackWithSpecialPrice: p.stackWithSpecialPrice,
      endsAt: p.endsAt,
    }));
}

/** Label promo di kartu warung (02), mis. "Diskon 20% menu pilihan". */
export const promoTitleOf = (shopId: string, livePromos: PromoRule[]): string | null =>
  livePromos.find((p) => p.shopId === shopId)?.title ?? null;

/** Harga spesial menu yang berlaku — hanya bila lebih murah dari harga normal. */
export function specialOf(
  item: { id: string; price: number },
  specials: SpecialPrices,
): { specialPrice: number | null; specialPromoTitle: string | null; specialEndsAt: Date | null } {
  const special = specials.get(item.id);
  const hasSpecial = !!special && special.price < item.price;
  return {
    specialPrice: hasSpecial ? special.price : null,
    specialPromoTitle: hasSpecial ? special.title : null,
    specialEndsAt: hasSpecial ? special.endsAt : null,
  };
}

/** Data pendukung untuk membentuk kartu warung (02) dari `NearbyRow`. */
export interface ShopCardContext {
  categories: Map<string, { slug: string; name: string }[]>;
  hours: ShopHours[];
  favorites: Set<string>;
  livePromos: PromoRule[];
  /** Istirahat berbatas, hari libur & status ramai per warung (`ShopsRepository.operationalFor`). */
  ops: Map<string, ShopOperational>;
  /** Foto profil warung (foto akun pemilik) per id warung (`ShopsService.logoUrls`). */
  logos: Map<string, string>;
  now: Date;
}

/** Bentuk respons hari libur. */
export function holidayResponse(h: {
  id: string;
  date: Date;
  note: string | null;
  closesEarlyMinute: number | null;
}): ShopHolidayResponse {
  return {
    id: h.id,
    date: dateOnly(h.date),
    note: h.note,
    closesEarlyAt: h.closesEarlyMinute === null ? null : formatHHmm(h.closesEarlyMinute),
  };
}

@Injectable()
export class ShopsService {
  constructor(
    private readonly repo: ShopsRepository,
    private readonly prisma: PrismaService,
    private readonly uploads: UploadsService,
    private readonly promoRules: PromoRulesReadService,
  ) {}

  // ───────────── Validasi input bersama ─────────────

  /** Jam buka: hari unik, buka ≠ tutup (tutup < buka = lewat tengah malam). */
  toDayHours(hours: ShopHoursDto[]): DayHours[] {
    const days = new Set<number>();
    return hours.map((h, i) => {
      const open = parseHHmm(h.open);
      const close = parseHHmm(h.close);
      if (days.has(h.dayOfWeek) || open === close) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          'Data yang dikirim tidak valid.',
          HttpStatus.BAD_REQUEST,
          [
            {
              field: `hours.${i}`,
              messages: [
                days.has(h.dayOfWeek) ? 'Hari ganda.' : 'Jam buka dan tutup tidak boleh sama.',
              ],
            },
          ],
        );
      }
      days.add(h.dayOfWeek);
      return { dayOfWeek: h.dayOfWeek, openMinute: open, closeMinute: close };
    });
  }

  /**
   * Slug kategori warung → id. Tiap slug harus kategori AKTIF atau sudah terpasang di `shopId`;
   * selain itu 400 VALIDATION_ERROR (field categorySlugs).
   */
  async resolveCategoryIds(slugs: string[], shopId: string | null = null): Promise<string[]> {
    const unique = [...new Set(slugs)];
    const ids = await this.repo.selectableCategoryIdsBySlugs(unique, shopId);
    if (ids.length !== unique.length) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [
          {
            field: 'categorySlugs',
            messages: ['Kategori tidak dikenal atau sudah tidak tersedia.'],
          },
        ],
      );
    }
    return ids;
  }

  // ───────────── Dipakai modul partners (pendaftaran) & admin ─────────────

  /** Buat/ubah data warung dari pendaftaran (langkah 2) — warung belum tampil (isActive=false). */
  async upsertFromRegistration(ownerId: string, dto: UpsertShopDto): Promise<string> {
    const hours = this.toDayHours(dto.hours);
    const current = await this.prisma.shop.findUnique({ where: { ownerId }, select: { id: true } });
    const categoryIds = await this.resolveCategoryIds(dto.categorySlugs, current?.id ?? null);
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.shop.findUnique({ where: { ownerId }, select: { id: true } });
      const data = {
        name: dto.name,
        address: dto.address,
        phone: dto.phone ?? null,
        description: dto.description ?? null,
      };
      let shopId: string;
      if (existing) {
        shopId = existing.id;
        await tx.shop.update({ where: { id: shopId }, data });
        await this.repo.updateLocation(shopId, dto.location.lat, dto.location.lng, tx);
      } else {
        shopId = await this.repo.insert(ownerId, { ...data, ...dto.location }, tx);
      }
      await this.repo.setCategories(shopId, categoryIds, tx);
      await this.repo.setHours(shopId, hours, tx);
      return shopId;
    });
  }

  async hasShop(ownerId: string): Promise<boolean> {
    return (await this.prisma.shop.count({ where: { ownerId } })) > 0;
  }

  /** Admin: ganti alamat & titik lokasi warung milik `ownerId`; null bila belum punya warung. */
  async updateLocationByAdmin(
    ownerId: string,
    input: { address: string; location: { lat: number; lng: number } },
  ): Promise<{
    before: { address: string; location: { lat: number; lng: number } };
  } | null> {
    const shop = await this.prisma.shop.findUnique({
      where: { ownerId },
      select: { id: true, address: true },
    });
    if (!shop) return null;
    const before = { address: shop.address, location: await this.repo.location(shop.id) };
    await this.prisma.$transaction(async (tx) => {
      await tx.shop.update({ where: { id: shop.id }, data: { address: input.address } });
      await this.repo.updateLocation(shop.id, input.location.lat, input.location.lng, tx);
    });
    return { before };
  }

  /** Persetujuan admin → warung tampil di aplikasi. */
  async activate(ownerId: string, tx: Prisma.TransactionClient): Promise<void> {
    await tx.shop.update({ where: { ownerId }, data: { isActive: true } });
  }

  async namesByOwners(ownerIds: string[]): Promise<Map<string, string>> {
    const rows = await this.prisma.shop.findMany({
      where: { ownerId: { in: ownerIds } },
      select: { ownerId: true, name: true },
    });
    return new Map(rows.map((r) => [r.ownerId, r.name]));
  }

  /** Ringkasan untuk layar admin A02. */
  async summaryForOwner(ownerId: string) {
    const shop = await this.prisma.shop.findUnique({
      where: { ownerId },
      include: { categories: { include: { category: true } }, hours: true },
    });
    if (!shop) return null;
    return {
      id: shop.id,
      name: shop.name,
      address: shop.address,
      phone: shop.phone,
      description: shop.description,
      location: await this.repo.location(shop.id),
      categories: shop.categories.map((c) => ({ slug: c.category.slug, name: c.category.name })),
      hours: shop.hours.map((h) => this.hoursResponse(h)),
    };
  }

  /** A01 "warung buka": warung aktif yang sedang buka sekarang (status manual + jam buka). */
  async countOpenNow(at: Date = new Date()): Promise<number> {
    const shops = await this.prisma.shop.findMany({
      where: { isActive: true },
      include: { hours: true },
    });
    const ops = await this.repo.operationalFor(
      shops.map((s) => s.id),
      at,
    );
    return shops.filter((s) => this.stateOf(s, s.hours, ops.get(s.id), at).isOpen).length;
  }

  /** Ulasan baru (Fase 9): rata-rata = ratingSum / ratingCount. */
  async addRating(shopId: string, stars: number, tx: Prisma.TransactionClient): Promise<void> {
    await tx.shop.update({
      where: { id: shopId },
      data: { ratingSum: { increment: stars }, ratingCount: { increment: 1 } },
    });
  }

  /** Data jemput untuk pesanan (Fase 6): pemilik (penerima hasil), nama, alamat, titik. */
  /** GET /shop-categories: kategori warung AKTIF (urut sortOrder → nama) + ikon. */
  async categoryOptions(): Promise<ShopCategoryOptionResponse[]> {
    const rows = await this.prisma.shopCategory.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { slug: true, name: true, image: true },
    });
    return rows.map((c) => ({
      slug: c.slug,
      name: c.name,
      imageUrl: this.uploads.publicUrl(c.image, CATEGORY_IMAGE_WIDTH),
    }));
  }

  async pickupInfo(shopId: string): Promise<PickupInfo> {
    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
      select: { ownerId: true, name: true, address: true, phone: true },
    });
    if (!shop) throw new NotFoundException();
    return { ...shop, location: await this.repo.location(shopId) };
  }

  /**
   * Foto profil warung = foto akun pemiliknya (diatur di Profil merchant), thumbnail CDN.
   * Warung tanpa foto / pemilik dihapus tidak ada di map → FE memakai inisial.
   */
  async logoUrls(shopIds: ReadonlyArray<string>): Promise<Map<string, string>> {
    const ids = [...new Set(shopIds)];
    if (!ids.length) return new Map();
    const rows = await this.prisma.shop.findMany({
      where: {
        id: { in: ids },
        owner: { avatarAssetId: { not: null }, status: { not: 'DELETED' } },
      },
      select: {
        id: true,
        owner: { select: { avatar: { select: { publicId: true, version: true, format: true } } } },
      },
    });
    const map = new Map<string, string>();
    for (const r of rows) {
      const url = this.uploads.publicUrl(r.owner.avatar, SHOP_LOGO_WIDTH);
      if (url) map.set(r.id, url);
    }
    return map;
  }

  /** `pickupInfo` untuk banyak warung sekaligus (satu kueri). Warung yang tidak ada tidak masuk map. */
  async pickupInfos(shopIds: string[]): Promise<Map<string, PickupInfo>> {
    const rows = await this.repo.pickupRows([...new Set(shopIds)]);
    return new Map(
      rows.map((r) => [
        r.id,
        {
          ownerId: r.ownerId,
          name: r.name,
          address: r.address,
          phone: r.phone,
          location: { lat: r.lat, lng: r.lng },
        },
      ]),
    );
  }

  // ───────────── Merchant (M10) ─────────────

  async getOwnedShopId(ownerId: string): Promise<string> {
    const shop = await this.prisma.shop.findUnique({ where: { ownerId }, select: { id: true } });
    if (!shop) {
      throw new AppException(
        ErrorCode.SHOP_NOT_FOUND,
        'Data warung belum diisi.',
        HttpStatus.NOT_FOUND,
      );
    }
    return shop.id;
  }

  async getMerchantShop(ownerId: string): Promise<MerchantShopResponse> {
    const shopId = await this.getOwnedShopId(ownerId);
    // "Tutup sementara" yang sudah lewat langsung dibuka lagi (jaring pengaman job `break-end`).
    await this.reopenExpiredBreaks(new Date(), shopId);
    const detail = await this.buildDetail(shopId, { includeUnavailable: true });
    const [shop, holidays] = await Promise.all([
      this.prisma.shop.findUniqueOrThrow({ where: { id: shopId } }),
      this.upcomingHolidays(shopId, MERCHANT_HOLIDAYS),
    ]);
    return {
      ...detail,
      isActive: shop.isActive,
      opStatus: shop.opStatus,
      settings: settingsOf(shop),
      holidays,
    };
  }

  /** Hari libur mulai hari ini (WIB), urut tanggal. */
  async upcomingHolidays(shopId: string, take?: number): Promise<ShopHolidayResponse[]> {
    const rows = await this.prisma.shopHoliday.findMany({
      where: { shopId, date: { gte: toDateColumn(toWibDate(new Date())) } },
      orderBy: { date: 'asc' },
      take,
    });
    return rows.map(holidayResponse);
  }

  /**
   * Akhiri "tutup sementara" yang sudah lewat `breakUntil` → opStatus OPEN (satu UPDATE bersyarat,
   * idempoten). Dipanggil job `break-end`, sapuan tiap menit, dan saat merchant membuka M10.
   */
  async reopenExpiredBreaks(now: Date = new Date(), shopId?: string): Promise<number> {
    const r = await this.prisma.shop.updateMany({
      where: { opStatus: 'BREAK', breakUntil: { lte: now }, ...(shopId && { id: shopId }) },
      data: { opStatus: 'OPEN', breakUntil: null, manualOpenAt: null },
    });
    return r.count;
  }

  async updateProfile(ownerId: string, dto: UpdateShopProfileDto): Promise<MerchantShopResponse> {
    const shopId = await this.getOwnedShopId(ownerId);
    const categoryIds = dto.categorySlugs
      ? await this.resolveCategoryIds(dto.categorySlugs, shopId)
      : null;
    await this.prisma.$transaction(async (tx) => {
      await tx.shop.update({
        where: { id: shopId },
        data: { name: dto.name, phone: dto.phone, description: dto.description },
      });
      if (categoryIds) await this.repo.setCategories(shopId, categoryIds, tx);
    });
    return this.getMerchantShop(ownerId);
  }

  async setHours(ownerId: string, hours: ShopHoursDto[]): Promise<MerchantShopResponse> {
    const shopId = await this.getOwnedShopId(ownerId);
    const dayHours = this.toDayHours(hours);
    await this.prisma.$transaction((tx) => this.repo.setHours(shopId, dayHours, tx));
    return this.getMerchantShop(ownerId);
  }

  async setStatus(ownerId: string, opStatus: ShopOperationalStatus): Promise<MerchantShopResponse> {
    const shopId = await this.getOwnedShopId(ownerId);
    // "Buka" di luar jam operasional → buka manual sampai ditutup / jam buka berikutnya.
    const manualOpenAt = opStatus === 'OPEN' ? await this.manualOpenStart(shopId) : null;
    // Tombol manual selalu menghapus akhir "tutup sementara" (BREAK manual = tanpa buka otomatis).
    await this.prisma.shop.update({
      where: { id: shopId },
      data: { opStatus, breakUntil: null, manualOpenAt },
    });
    return this.getMerchantShop(ownerId);
  }

  /** Waktu mulai buka manual bila saat ini di luar jadwal buka (tutup/libur/tanpa jadwal); null bila jadwal sedang buka. */
  private async manualOpenStart(shopId: string, now: Date = new Date()): Promise<Date | null> {
    const [hours, ops] = await Promise.all([
      this.repo.hoursFor([shopId]),
      this.repo.operationalFor([shopId], now),
    ]);
    const scheduled = computeOpenState(
      { isActive: true, opStatus: 'OPEN', breakUntil: null, manualOpenAt: null },
      hours.filter((h) => h.shopId === shopId),
      now,
      ops.get(shopId)?.holidays ?? [],
    );
    return scheduled.isOpen ? null : now;
  }

  async setBanner(ownerId: string, publicId: string): Promise<MerchantShopResponse> {
    const shopId = await this.getOwnedShopId(ownerId);
    const { asset, resource } = await this.uploads.verify(ownerId, 'SHOP_BANNER', publicId);
    await this.prisma.$transaction(async (tx) => {
      const old = await tx.shop.findUniqueOrThrow({
        where: { id: shopId },
        select: { bannerAssetId: true },
      });
      await this.uploads.markAttached(asset, resource, tx);
      await tx.shop.update({ where: { id: shopId }, data: { bannerAssetId: asset.id } });
      await this.uploads.release(old.bannerAssetId, tx);
    });
    return this.getMerchantShop(ownerId);
  }

  // ───────────── Publik (02, 03, 03b) ─────────────

  async list(query: ListShopsQueryDto, userId?: string): Promise<ShopListResponse> {
    if (query.favorites && !userId) {
      throw new AppException(
        ErrorCode.UNAUTHORIZED,
        'Masuk untuk melihat favorit.',
        HttpStatus.UNAUTHORIZED,
      );
    }
    const rows = await this.repo.searchNearby({
      lat: query.lat,
      lng: query.lng,
      radiusM: query.radiusKm * 1000,
      categorySlug: query.category,
      categorySlugs: query.categories,
      menuCategoryIds: query.menuCategories,
      minRating: query.minRating,
      ratingBand: query.rating,
      q: query.q,
      favoritesOf: query.favorites ? userId : undefined,
      limit: MAX_SCAN,
    });
    const ids = rows.map((r) => r.id);
    const now = new Date();
    const [hours, categories, favorites, livePromos, ops, logos] = await Promise.all([
      this.repo.hoursFor(ids),
      this.repo.categoriesFor(ids),
      userId ? this.repo.favoriteIds(userId, ids) : Promise.resolve(new Set<string>()),
      this.livePromos(ids, now),
      this.repo.operationalFor(ids, now),
      this.logoUrls(ids),
    ]);
    const ctx: ShopCardContext = { categories, hours, favorites, livePromos, ops, logos, now };
    const items = rows.map((r) => this.shopCard(r, ctx));
    // Warung buka lebih dulu, lalu yang terdekat.
    items.sort(
      (a, b) =>
        Number(b.openState.isOpen) - Number(a.openState.isOpen) || a.distanceKm - b.distanceKm,
    );
    const start = (query.page - 1) * query.limit;
    const page = items.slice(start, start + query.limit);
    // Cuplikan menu hanya untuk warung di halaman ini (satu kueri).
    const previews = await this.menuPreviews(
      page.map((i) => i.id),
      livePromos,
      now,
    );
    for (const i of page) i.menuPreview = previews.get(i.id) ?? [];
    return {
      ...paginate(page, items.length, query),
      openCount: items.filter((i) => i.openState.isOpen).length,
    };
  }

  /** ≤ MENU_PREVIEW_LIMIT menu tersedia per warung (rekomendasi → urutan menu), dengan harga spesial. */
  /**
   * Menu terlaris per warung untuk beranda: hanya menu yang terjual (pesanan DELIVERED sejak
   * `since`, baris yang dihapus tidak dihitung), urut jumlah terjual, ≤ MENU_PREVIEW_LIMIT per warung.
   * Menu yang sudah dihapus / sedang habis tidak ditampilkan.
   */
  async bestSellingMenuPreviews(
    shopIds: string[],
    since: Date,
    livePromos: PromoRule[],
    now: Date,
  ): Promise<Map<string, MenuItemResponse[]>> {
    const map = new Map<string, MenuItemResponse[]>();
    if (!shopIds.length) return map;
    const sold = await this.prisma.orderItem.groupBy({
      by: ['menuItemId'],
      where: {
        removedAt: null,
        order: { shopId: { in: shopIds }, status: 'DELIVERED', deliveredAt: { gte: since } },
      },
      _sum: { qty: true },
    });
    const soldOf = new Map(sold.map((r) => [r.menuItemId, r._sum.qty ?? 0]));
    const ids = [...soldOf].filter(([, n]) => n > 0).map(([id]) => id);
    if (!ids.length) return map;
    const rows = await this.prisma.menuItem.findMany({
      where: { id: { in: ids }, deletedAt: null, isAvailable: true },
      include: { photo: true },
    });
    rows.sort(
      (a, b) =>
        (soldOf.get(b.id) ?? 0) - (soldOf.get(a.id) ?? 0) ||
        Number(b.isRecommended) - Number(a.isRecommended) ||
        a.sortOrder - b.sortOrder,
    );
    const specials = this.specialPrices(livePromos, now);
    for (const r of rows) {
      const list = map.get(r.shopId) ?? [];
      if (list.length >= MENU_PREVIEW_LIMIT) continue;
      list.push(this.menuItemResponse(r, specials));
      map.set(r.shopId, list);
    }
    return map;
  }

  async menuPreviews(
    shopIds: string[],
    livePromos: PromoRule[],
    now: Date,
  ): Promise<Map<string, MenuItemResponse[]>> {
    const map = new Map<string, MenuItemResponse[]>();
    if (!shopIds.length) return map;
    const rows = await this.prisma.menuItem.findMany({
      where: { shopId: { in: shopIds }, deletedAt: null, isAvailable: true },
      include: { photo: true },
      orderBy: [{ isRecommended: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    const specials = this.specialPrices(livePromos, now);
    for (const r of rows) {
      const list = map.get(r.shopId) ?? [];
      if (list.length >= MENU_PREVIEW_LIMIT) continue;
      list.push(this.menuItemResponse(r, specials));
      map.set(r.shopId, list);
    }
    return map;
  }

  async detail(
    shopId: string,
    at?: { lat?: number; lng?: number },
    userId?: string,
  ): Promise<ShopDetailResponse> {
    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
      select: { isActive: true },
    });
    // Warung belum aktif tidak boleh terlihat publik (tidak dibedakan dari "tidak ada").
    if (!shop?.isActive) throw new NotFoundException();
    const detail = await this.buildDetail(shopId, { includeUnavailable: true });
    const [distance, favorites] = await Promise.all([
      at?.lat !== undefined && at.lng !== undefined
        ? this.repo.distanceM(shopId, at.lat, at.lng)
        : null,
      userId ? this.repo.favoriteIds(userId, [shopId]) : new Set<string>(),
    ]);
    return {
      ...detail,
      distanceKm: distance === null ? null : Math.round(distance / 100) / 10,
      isFavorite: favorites.has(shopId),
    };
  }

  /**
   * Validasi checkout (Fase 6): warung aktif & buka sekarang, item ada di warung itu & tersedia.
   * AC Fase 3: warung tutup tidak bisa dipesan.
   */
  async assertOrderable(shopId: string, itemIds: string[], at: Date = new Date()): Promise<void> {
    const { state, unavailableItemIds: unavailable } = await this.orderability(shopId, itemIds, at);
    if (!state.isOpen) {
      throw new AppException(ErrorCode.SHOP_CLOSED, 'Warung sedang tutup.', HttpStatus.CONFLICT, {
        reason: state.reason,
        nextOpenAt: state.nextOpenAt,
      });
    }
    if (state.busy) throw shopBusy();
    if (unavailable.length) {
      throw new AppException(
        ErrorCode.MENU_ITEM_UNAVAILABLE,
        'Ada menu yang sudah habis.',
        HttpStatus.CONFLICT,
        {
          itemIds: unavailable,
        },
      );
    }
  }

  /** Status pesanan tanpa melempar error (dipakai quote 04b untuk menampilkan peringatan). */
  async orderability(
    shopId: string,
    itemIds: string[],
    at: Date = new Date(),
  ): Promise<{ state: OpenStateResponse; unavailableItemIds: string[] }> {
    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
      include: { hours: true },
    });
    if (!shop) throw new NotFoundException();
    const [items, ops] = await Promise.all([
      this.prisma.menuItem.findMany({
        where: { id: { in: itemIds }, shopId, deletedAt: null },
        select: { id: true, isAvailable: true },
      }),
      this.repo.operationalFor([shopId], at),
    ]);
    return {
      state: this.stateOf(shop, shop.hours, ops.get(shopId), at),
      unavailableItemIds: itemIds.filter((id) => !items.find((i) => i.id === id && i.isAvailable)),
    };
  }

  /** Menu milik warung (belum dihapus) — validasi promo & keranjang. */
  async menuItemsOf(
    shopId: string,
    ids: string[],
  ): Promise<Map<string, { name: string; price: number; isAvailable: boolean }>> {
    if (!ids.length) return new Map();
    const rows = await this.prisma.menuItem.findMany({
      where: { id: { in: ids }, shopId, deletedAt: null },
      select: { id: true, name: true, price: true, isAvailable: true },
    });
    return new Map(
      rows.map((r) => [r.id, { name: r.name, price: r.price, isAvailable: r.isAvailable }]),
    );
  }

  /** Data warung untuk quote/checkout — hanya warung aktif (selain itu 404). */
  async forQuote(
    shopId: string,
  ): Promise<{ id: string; name: string; location: { lat: number; lng: number } }> {
    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
      select: { id: true, name: true, isActive: true },
    });
    if (!shop?.isActive) throw new NotFoundException();
    return { id: shop.id, name: shop.name, location: await this.repo.location(shop.id) };
  }

  /** Promo warung yang sedang berlaku saat `at`. */
  async livePromos(shopIds: string[], at: Date = new Date()): Promise<PromoRule[]> {
    return (await this.promoRules.forShops(shopIds, at)).filter((p) => liveCheck(p, at) === null);
  }

  /** Harga spesial termurah yang sedang berlaku per menu. */
  specialPrices(promos: PromoRule[], at: Date = new Date()): SpecialPrices {
    const map: SpecialPrices = new Map();
    for (const p of promos) {
      if (p.type !== 'ITEM_PRICE' || liveCheck(p, at) !== null) continue;
      for (const [itemId, price] of p.items) {
        const current = map.get(itemId);
        if (price != null && (!current || price < current.price)) {
          map.set(itemId, { price, title: p.title, endsAt: p.endsAt });
        }
      }
    }
    return map;
  }

  // ───────────── Pembentuk respons ─────────────

  /**
   * `openState` publik: jadwal + status manual + istirahat berbatas + hari libur, ditambah `busy`
   * (pesanan berjalan ≥ maxActiveOrders). `busy` tidak mengubah `isOpen`.
   */
  stateOf(
    shop: ShopOpenInput,
    hours: DayHours[],
    ops: ShopOperational | undefined,
    at: Date = new Date(),
  ): OpenStateResponse {
    return {
      ...computeOpenState(
        { ...shop, breakUntil: ops?.breakUntil ?? shop.breakUntil ?? null },
        hours,
        at,
        ops?.holidays ?? [],
      ),
      busy: ops?.busy ?? false,
    };
  }

  /**
   * Batas "maks. pesanan berjalan" saat checkout, di dalam transaksi checkout. Baris warung dikunci
   * (FOR UPDATE) hanya bila batas diisi, jadi checkout paralel ke warung itu dihitung berurutan.
   */
  async assertCapacity(shopId: string, tx: Prisma.TransactionClient): Promise<void> {
    const plain = await tx.$queryRaw<{ max_active_orders: number | null }[]>`
      SELECT max_active_orders FROM shops WHERE id = ${shopId}`;
    if (plain[0]?.max_active_orders == null) return;
    const locked = await tx.$queryRaw<{ max_active_orders: number | null }[]>`
      SELECT max_active_orders FROM shops WHERE id = ${shopId} FOR UPDATE`;
    const max = locked[0]?.max_active_orders;
    if (max == null) return;
    const active = await tx.order.count({
      where: { shopId, status: { in: [...CAPACITY_STATUSES] } },
    });
    if (active >= max) throw shopBusy();
  }

  /**
   * Terima otomatis untuk pesanan baru (null = jangan): pengaturan aktif dan pesanan berjalan lain
   * (selain `orderId`) masih di bawah batas warung.
   */
  async autoAcceptConfig(
    shopId: string,
    orderId: string,
  ): Promise<{ ownerId: string; prepMinutes: number } | null> {
    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
      select: { ownerId: true, autoAccept: true, defaultPrepMinutes: true, maxActiveOrders: true },
    });
    if (!shop?.autoAccept) return null;
    if (shop.maxActiveOrders !== null) {
      const others = await this.prisma.order.count({
        where: { shopId, id: { not: orderId }, status: { in: [...CAPACITY_STATUSES] } },
      });
      if (others >= shop.maxActiveOrders) return null;
    }
    return { ownerId: shop.ownerId, prepMinutes: shop.defaultPrepMinutes };
  }

  /** Kartu warung (02) — dipakai daftar warung terdekat & "Pilihan terlaris". */
  shopCard(r: NearbyRow, ctx: ShopCardContext): ShopListItemResponse {
    return {
      id: r.id,
      name: r.name,
      categories: ctx.categories.get(r.id) ?? [],
      distanceKm: roundKm(r.distance_m),
      rating: shopRating(r.rating_sum, r.rating_count),
      bannerUrl: this.uploads.publicUrl(
        r.banner_public_id ? { publicId: r.banner_public_id, version: r.banner_version } : null,
        640,
      ),
      logoUrl: ctx.logos.get(r.id) ?? null,
      openState: this.stateOf(
        { isActive: r.is_active, opStatus: r.op_status, manualOpenAt: r.manual_open_at },
        ctx.hours.filter((h) => h.shopId === r.id),
        ctx.ops.get(r.id),
        ctx.now,
      ),
      isFavorite: ctx.favorites.has(r.id),
      promoTitle: promoTitleOf(r.id, ctx.livePromos),
      etaMinutes: etaMinutesOf(r.distance_m, r.default_prep_minutes),
      promos: promoSummariesOf(r.id, ctx.livePromos),
      menuPreview: [],
    };
  }

  /** URL foto menu (lebar yang sama di semua tampilan menu pelanggan). */
  menuPhotoUrl(photo: Pick<UploadedAsset, 'publicId' | 'version'> | null): string | null {
    return this.uploads.publicUrl(photo, 480);
  }

  menuItemResponse(i: ItemWithPhoto, specials: SpecialPrices = new Map()): MenuItemResponse {
    return {
      id: i.id,
      categoryId: i.categoryId,
      name: i.name,
      description: i.description,
      price: i.price,
      photoUrl: this.menuPhotoUrl(i.photo),
      isAvailable: i.isAvailable,
      isRecommended: i.isRecommended,
      sortOrder: i.sortOrder,
      ...specialOf(i, specials),
    };
  }

  private hoursResponse(h: DayHours) {
    return {
      dayOfWeek: h.dayOfWeek,
      open: formatHHmm(h.openMinute),
      close: formatHHmm(h.closeMinute),
    };
  }

  private async buildDetail(
    shopId: string,
    _opts: { includeUnavailable: boolean },
  ): Promise<
    Omit<ShopDetailResponse, 'distanceKm' | 'isFavorite'> & { distanceKm: null; isFavorite: false }
  > {
    const shop: ShopWithMedia & {
      hours: DayHours[];
      categories: { category: { slug: string; name: string } }[];
      menuItems: (ItemWithPhoto & { category: CategoryRef & { image: UploadedAsset | null } })[];
    } = await this.prisma.shop.findUniqueOrThrow({
      where: { id: shopId },
      include: {
        banner: true,
        hours: { orderBy: { dayOfWeek: 'asc' } },
        categories: { include: { category: true }, orderBy: { category: { sortOrder: 'asc' } } },
        menuItems: {
          where: { deletedAt: null },
          include: {
            photo: true,
            category: { select: { id: true, name: true, sortOrder: true, image: true } },
          },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        },
      },
    });
    const now = new Date();
    const [promos, ops, logos] = await Promise.all([
      this.livePromos([shopId], now),
      this.repo.operationalFor([shopId], now),
      this.logoUrls([shopId]),
    ]);
    const specials = this.specialPrices(promos, now);
    const items = shop.menuItems.map((i) => this.menuItemResponse(i, specials));
    // Menu per kategori GLOBAL: hanya kategori yang berisi menu warung ini, urut sortOrder global.
    const menu: MenuCategoryResponse[] = groupMenuByCategory(
      items,
      shop.menuItems.map(({ category: c }) => ({
        id: c.id,
        name: c.name,
        sortOrder: c.sortOrder,
        imageUrl: this.uploads.publicUrl(c.image, CATEGORY_IMAGE_WIDTH),
      })),
    );
    return {
      id: shop.id,
      name: shop.name,
      description: shop.description,
      phone: shop.phone,
      address: shop.address,
      location: await this.repo.location(shop.id),
      categories: shop.categories.map((c) => ({ slug: c.category.slug, name: c.category.name })),
      hours: shop.hours.map((h) => this.hoursResponse(h)),
      rating: shopRating(shop.ratingSum, shop.ratingCount),
      bannerUrl: this.uploads.publicUrl(shop.banner, 960),
      logoUrl: logos.get(shopId) ?? null,
      openState: this.stateOf(shop, shop.hours, ops.get(shopId), now),
      recommended: items.filter((i) => i.isRecommended),
      // "Diskon untukmu" (03/03b): promo keranjang warung yang sedang berlaku.
      promos: promoSummariesOf(shopId, promos),
      menu,
      distanceKm: null,
      isFavorite: false,
    };
  }
}

/** 409 SHOP_BUSY — pesanan berjalan sudah mencapai batas warung. */
export function shopBusy(): AppException {
  return new AppException(
    ErrorCode.SHOP_BUSY,
    'Warung sedang ramai, coba lagi sebentar lagi.',
    HttpStatus.CONFLICT,
  );
}

export function settingsOf(
  shop: Pick<Shop, 'autoAccept' | 'defaultPrepMinutes' | 'maxActiveOrders' | 'breakUntil'>,
): ShopSettingsResponse {
  return {
    autoAccept: shop.autoAccept,
    defaultPrepMinutes: shop.defaultPrepMinutes,
    maxActiveOrders: shop.maxActiveOrders,
    breakUntil: shop.breakUntil,
  };
}
