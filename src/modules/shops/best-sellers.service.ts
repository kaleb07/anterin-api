import { Injectable } from '@nestjs/common';
import { BEST_SELLER_WINDOW_DAYS, rankBestSellers, ratingAverage } from './best-sellers';
import type { BestSellersQueryDto } from './dto/shop.dto';
import type { BestSellersResponse } from './dto/shop.response';
import { type BestSellerFilter, ShopsRepository } from './shops.repository';
import { ShopsService, promoTitleOf, roundKm, shopRating, specialOf } from './shops.service';

const DAY_MS = 24 * 3600_000;

/** Layar 01 "Pilihan terlaris": menu & warung terlaris di sekitar pelanggan ("X terjual"). */
@Injectable()
export class BestSellersService {
  constructor(
    private readonly repo: ShopsRepository,
    private readonly shops: ShopsService,
  ) {}

  async get(query: BestSellersQueryDto, now: Date = new Date()): Promise<BestSellersResponse> {
    const filter: BestSellerFilter = {
      lat: query.lat,
      lng: query.lng,
      radiusM: query.radiusKm * 1000,
      since: new Date(now.getTime() - BEST_SELLER_WINDOW_DAYS * DAY_MS),
      limit: query.limit,
    };
    const [shopRows, menuRows] = await Promise.all([
      this.repo.bestSellerShops(filter),
      this.repo.bestSellerMenuItems(filter),
    ]);

    // Beranda hanya menampilkan warung yang sudah punya penjualan dalam jendela.
    const shopPicks = rankBestSellers(
      shopRows
        .filter((r) => Number(r.sold_count) > 0)
        .map((r) => ({
          id: r.id,
          soldCount: Number(r.sold_count),
          ratingAverage: ratingAverage(Number(r.rating_sum), Number(r.rating_count)),
          distanceM: Number(r.distance_m),
          row: r,
        })),
      query.limit,
    );
    const menuPicks = rankBestSellers(
      menuRows.map((r) => ({
        id: r.id,
        soldCount: Number(r.sold_count),
        ratingAverage: ratingAverage(Number(r.shop_rating_sum), Number(r.shop_rating_count)),
        distanceM: Number(r.distance_m),
        isRecommended: r.is_recommended,
        row: r,
      })),
      query.limit,
    );

    const listIds = shopPicks.map((p) => p.id);
    const allIds = [...new Set([...listIds, ...menuPicks.map((p) => p.row.shop_id)])];
    const [hours, categories, livePromos, ops, logos] = await Promise.all([
      this.repo.hoursFor(allIds),
      this.repo.categoriesFor(listIds),
      this.shops.livePromos(allIds, now),
      this.repo.operationalFor(allIds, now),
      this.shops.logoUrls(listIds),
    ]);
    const specials = this.shops.specialPrices(livePromos, now);
    // Menu terlaris tiap warung (hanya yang pernah terjual, urut jumlah terjual).
    const previews = await this.shops.bestSellingMenuPreviews(
      listIds,
      filter.since,
      livePromos,
      now,
    );
    const ctx = { categories, hours, favorites: new Set<string>(), livePromos, ops, logos, now };

    return {
      windowDays: BEST_SELLER_WINDOW_DAYS,
      menu: menuPicks.map(({ row: r, soldCount }) => {
        const price = Number(r.price);
        const { specialPrice, specialPromoTitle } = specialOf({ id: r.id, price }, specials);
        return {
          menuItemId: r.id,
          name: r.name,
          photoUrl: this.shops.menuPhotoUrl(
            r.photo_public_id ? { publicId: r.photo_public_id, version: r.photo_version } : null,
          ),
          price,
          specialPrice,
          specialPromoTitle,
          isAvailable: r.is_available,
          soldCount,
          shop: {
            id: r.shop_id,
            name: r.shop_name,
            distanceKm: roundKm(r.distance_m),
            rating: shopRating(Number(r.shop_rating_sum), Number(r.shop_rating_count)),
            isOpen: this.shops.stateOf(
              {
                isActive: r.shop_is_active,
                opStatus: r.shop_op_status,
                manualOpenAt: r.shop_manual_open_at,
              },
              hours.filter((h) => h.shopId === r.shop_id),
              ops.get(r.shop_id),
              now,
            ).isOpen,
            promoTitle: promoTitleOf(r.shop_id, livePromos),
          },
        };
      }),
      shops: shopPicks.map(({ row, soldCount }) => ({
        ...this.shops.shopCard(row, ctx),
        menuPreview: previews.get(row.id) ?? [],
        soldCount,
      })),
    };
  }
}
