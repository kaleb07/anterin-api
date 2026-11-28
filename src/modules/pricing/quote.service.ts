import { HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import type { LatLng } from '@/common/utils/geo';
import { MapsService } from '@/infrastructure/maps/maps.service';
import { AddressesService } from '@/modules/addresses/addresses.service';
import { PromoRulesReadService } from '@/modules/promos/promo-rules-read.service';
import { SettingsService } from '@/modules/settings/settings.service';
import { ShopsService } from '@/modules/shops/shops.service';
import { foodDeliveryFee } from './delivery-fee';
import type { QuoteRequestDto, QuoteResponse } from './dto/quote.dto';
import { PricingService } from './pricing.service';

/**
 * Orkestrasi I/O untuk quote keranjang (04/04b): memuat menu, promo, jarak & tarif, lalu
 * menyerahkan perhitungan ke PricingService (murni). Checkout (Fase 6) memakai ulang ini.
 */
@Injectable()
export class QuoteService {
  constructor(
    private readonly pricing: PricingService,
    private readonly shops: ShopsService,
    private readonly addresses: AddressesService,
    private readonly promoRules: PromoRulesReadService,
    private readonly maps: MapsService,
    private readonly settings: SettingsService,
  ) {}

  async quote(userId: string, dto: QuoteRequestDto, at: Date = new Date()): Promise<QuoteResponse> {
    const shop = await this.shops.forQuote(dto.shopId);
    const destination = await this.destination(userId, dto);

    // Gabungkan item ganda & pastikan semua milik warung ini.
    const qtyById = new Map<string, number>();
    for (const i of dto.items) qtyById.set(i.menuItemId, (qtyById.get(i.menuItemId) ?? 0) + i.qty);
    const ids = [...qtyById.keys()];
    const menu = await this.shops.menuItemsOf(shop.id, ids);
    const unknown = ids.filter((id) => !menu.has(id));
    if (unknown.length) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [{ field: 'items', messages: ['Ada menu yang tidak tersedia di warung ini.'] }],
      );
    }

    const [route, tariff, shopPromos, platformPromos, orderability] = await Promise.all([
      this.maps.route(shop.location, destination),
      this.settings.get('pricing.food'),
      this.promoRules.forShops([shop.id], at),
      this.promoRules.platform(at),
      this.shops.orderability(shop.id, ids, at),
    ]);
    const cartPromos = [
      ...shopPromos.filter((p) => p.type === 'PCT' || p.type === 'NOMINAL'),
      ...platformPromos.filter((p) => p.type === 'DELIVERY_FEE'),
    ];
    const itemPromos = shopPromos.filter((p) => p.type === 'ITEM_PRICE');
    const usage = await this.promoRules.usage(
      userId,
      [...cartPromos, ...itemPromos].map((p) => p.id),
      at,
    );

    const deliveryFee = foodDeliveryFee(route.distanceMeters, tariff);
    const result = this.pricing.quote({
      at,
      items: ids.map((id) => ({
        menuItemId: id,
        name: menu.get(id)!.name,
        price: menu.get(id)!.price,
        qty: qtyById.get(id)!,
      })),
      itemPromos,
      cartPromos,
      usage,
      deliveryFee,
      selectedPromoId: dto.promoId,
    });

    return {
      shopId: shop.id,
      shopName: shop.name,
      lines: result.lines,
      originalSubtotal: result.originalSubtotal,
      subtotal: result.subtotal,
      promos: result.promos,
      appliedPromoId: result.appliedPromoId,
      rejectedPromo: result.rejectedPromo,
      itemDiscount: result.itemDiscount,
      delivery: {
        distanceMeters: route.distanceMeters,
        distanceKm: Math.round(route.distanceMeters / 100) / 10,
        durationMin: Math.max(1, Math.round(route.durationSec / 60)),
        estimated: route.source === 'ESTIMATE',
        maxDistanceKm: tariff.maxDistanceKm,
        withinRange: route.distanceMeters <= tariff.maxDistanceKm * 1000,
        fee: deliveryFee,
        discount: result.deliveryDiscount,
      },
      total: result.total,
      orderable: {
        ok: orderability.state.isOpen && orderability.unavailableItemIds.length === 0,
        shopState: orderability.state,
        unavailableItemIds: orderability.unavailableItemIds,
      },
    };
  }

  private async destination(userId: string, dto: QuoteRequestDto): Promise<LatLng> {
    if (dto.addressId) return (await this.addresses.getOwned(userId, dto.addressId)).location;
    if (dto.location) return dto.location;
    throw new AppException(
      ErrorCode.VALIDATION_ERROR,
      'Data yang dikirim tidak valid.',
      HttpStatus.BAD_REQUEST,
      [{ field: 'addressId', messages: ['Pilih alamat antar.'] }],
    );
  }
}
