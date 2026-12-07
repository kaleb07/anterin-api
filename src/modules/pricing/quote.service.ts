import { HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import type { LatLng } from '@/common/utils/geo';
import { MapsService } from '@/infrastructure/maps/maps.service';
import { AddressesService } from '@/modules/addresses/addresses.service';
import { PromoRulesReadService } from '@/modules/promos/promo-rules-read.service';
import { ServiceAreasService } from '@/modules/service-areas/service-areas.service';
import { SettingsService } from '@/modules/settings/settings.service';
import { ShopsService } from '@/modules/shops/shops.service';
import { foodDeliveryFee } from './delivery-fee';
import { inArea } from './promo-rules';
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
    private readonly areas: ServiceAreasService,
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

    const [route, defaults, shopPromos, platformPromos, orderability, pickupArea, dropArea] =
      await Promise.all([
        this.maps.route(shop.location, destination),
        this.settings.get('pricing.food'),
        this.promoRules.forShops([shop.id], at),
        this.promoRules.platform(at),
        this.shops.orderability(shop.id, ids, at),
        // Fase 10b: area warung menentukan tarif, status aktif & jam operasional; tujuan harus di area aktif.
        this.areas.availability(shop.location, 'food', at),
        this.areas.availability(destination, 'food', at),
      ]);
    const areaFee = await this.areas.fees(pickupArea.area?.id);
    const tariff = {
      ...defaults,
      baseFee: areaFee?.foodBase ?? defaults.baseFee,
      baseKm: areaFee?.foodBaseKm ?? defaults.baseKm,
      perKm: areaFee?.foodPerKm ?? defaults.perKm,
    };
    // Tujuan cukup berada di area aktif yang melayani makanan (jam operasional mengikuti area warung).
    const dropOk = dropArea.available || dropArea.reason === 'CLOSED';
    const areaCheck = !pickupArea.available
      ? { ok: false, point: 'PICKUP' as const, availability: pickupArea }
      : !dropOk
        ? { ok: false, point: 'DROP' as const, availability: dropArea }
        : { ok: true, point: null, availability: pickupArea };
    const cartPromos = [
      ...shopPromos.filter((p) => p.type === 'PCT' || p.type === 'NOMINAL'),
      // Voucher ongkir mengikuti wilayah warung (tempat ongkir dihitung).
      ...platformPromos.filter((p) => p.type === 'DELIVERY_FEE' && inArea(p, pickupArea.area?.id)),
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
      selectedDeliveryPromoId: dto.deliveryPromoId,
    });

    return {
      shopId: shop.id,
      shopName: shop.name,
      lines: result.lines,
      originalSubtotal: result.originalSubtotal,
      subtotal: result.subtotal,
      promos: result.promos,
      appliedPromoId: result.appliedPromoId,
      appliedDeliveryPromoId: result.appliedDeliveryPromoId,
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
      area: {
        ok: areaCheck.ok,
        point: areaCheck.point,
        reason: areaCheck.ok ? null : areaCheck.availability.reason,
        id: pickupArea.area?.id ?? null,
        name: pickupArea.area?.name ?? null,
        nextOpenAt: areaCheck.ok ? null : areaCheck.availability.nextOpenAt,
        customFees: !!areaFee,
      },
      orderable: {
        ok:
          orderability.state.isOpen &&
          !orderability.state.busy &&
          orderability.unavailableItemIds.length === 0 &&
          areaCheck.ok,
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
