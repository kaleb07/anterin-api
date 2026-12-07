import { Injectable } from '@nestjs/common';
import {
  type CustomerUsage,
  type IneligibleReason,
  type PromoRule,
  cartDiscount,
  liveCheck,
  reasonMessage,
} from './promo-rules';

export interface CartLineInput {
  menuItemId: string;
  name: string;
  /** Harga normal (integer rupiah). */
  price: number;
  qty: number;
}

export interface QuoteInput {
  at: Date;
  items: CartLineInput[];
  /** Promo ITEM_PRICE warung (kandidat; yang tidak berlaku diabaikan). */
  itemPromos: PromoRule[];
  /** Promo keranjang warung (PCT/NOMINAL) + promo platform (DELIVERY_FEE). */
  cartPromos: PromoRule[];
  /** Pemakaian promo oleh pelanggan ini, per promoId. */
  usage: Map<string, CustomerUsage>;
  /** Ongkir sebelum potongan. */
  deliveryFee: number;
  /**
   * Voucher pesanan (PCT/NOMINAL): undefined = pilih otomatis yang paling hemat; null = tanpa
   * voucher; id = pilihan pelanggan. Kompatibel lama: id DELIVERY_FEE di sini = voucher ongkir
   * (bila `selectedDeliveryPromoId` kosong) dan tanpa voucher pesanan.
   */
  selectedPromoId?: string | null;
  /** Voucher ongkir (DELIVERY_FEE), aturan sama dengan `selectedPromoId`. */
  selectedDeliveryPromoId?: string | null;
}

export interface QuoteLine {
  menuItemId: string;
  name: string;
  qty: number;
  unitPrice: number;
  /** Harga setelah harga spesial (sama dengan unitPrice bila tidak ada). */
  effectiveUnitPrice: number;
  specialPromoId: string | null;
  lineTotal: number;
}

export interface PromoOption {
  promoId: string;
  title: string;
  type: PromoRule['type'];
  eligible: boolean;
  reason: IneligibleReason | null;
  message: string | null;
  /** MIN_SUBTOTAL: kekurangan belanja (rupiah). */
  shortfall: number;
  /** Potongan menu (PCT/NOMINAL) bila dipakai. */
  itemDiscount: number;
  /** Potongan ongkir (DELIVERY_FEE) bila dipakai. */
  deliveryDiscount: number;
  /** Syarat voucher (untuk kartu & "Lihat detail" di keranjang). */
  percent: number | null;
  amount: number | null;
  maxDiscount: number | null;
  minSubtotal: number;
  scope: PromoRule['scope'];
  stackWithSpecialPrice: boolean;
  customerLimit: PromoRule['customerLimit'];
  endsAt: Date;
}

export interface QuoteResult {
  lines: QuoteLine[];
  /** Total harga normal (sebelum harga spesial). */
  originalSubtotal: number;
  /** Total setelah harga spesial — "Subtotal" di 04b. */
  subtotal: number;
  promos: PromoOption[];
  /** Voucher pesanan (PCT/NOMINAL) yang terpakai. */
  appliedPromoId: string | null;
  /** Voucher ongkir (DELIVERY_FEE) yang terpakai. */
  appliedDeliveryPromoId: string | null;
  /** Promo yang dipilih pelanggan tapi tidak berlaku (voucher pesanan didahulukan). */
  rejectedPromo: {
    promoId: string;
    reason: IneligibleReason | 'NOT_FOUND';
    message: string;
  } | null;
  itemDiscount: number;
  deliveryFee: number;
  deliveryDiscount: number;
  total: number;
  /** Promo ITEM_PRICE yang terpakai (untuk kuota saat checkout). */
  specialPromoIds: string[];
}

/**
 * Mesin harga — MURNI (tanpa I/O, deterministik untuk input yang sama). Aturan:
 * 1. Harga spesial (ITEM_PRICE) otomatis terpasang di harga menu; bila ada beberapa, ambil termurah.
 * 2. Maksimal satu voucher pesanan (PCT / NOMINAL) + satu voucher ongkir (DELIVERY_FEE).
 * 3. Promo keranjang TIDAK ditumpuk dengan harga spesial, kecuali `stackWithSpecialPrice`:
 *    menu berharga spesial tidak ikut dasar perhitungan maupun minimum belanja.
 * 4. Semua angka integer rupiah; potongan dibulatkan ke bawah dan tidak melebihi dasarnya.
 */
@Injectable()
export class PricingService {
  quote(input: QuoteInput): QuoteResult {
    const lines = this.applySpecialPrices(input);
    const originalSubtotal = sum(lines.map((l) => l.unitPrice * l.qty));
    const subtotal = sum(lines.map((l) => l.lineTotal));

    const promos = input.cartPromos.map((p) => this.evaluate(p, lines, subtotal, input));
    const eligible = promos.filter((p) => p.eligible);

    const isDelivery = (p: PromoOption) => p.type === 'DELIVERY_FEE';
    let orderSel = input.selectedPromoId;
    let deliverySel = input.selectedDeliveryPromoId;
    // Klien lama mengirim satu promoId; bila itu voucher ongkir, perlakukan sebagai pilihan ongkir.
    const legacyDelivery = promos.find((p) => p.promoId === orderSel && isDelivery(p));
    if (legacyDelivery && deliverySel === undefined) {
      deliverySel = legacyDelivery.promoId;
      orderSel = null;
    }

    const rejections: NonNullable<QuoteResult['rejectedPromo']>[] = [];
    const pick = (
      sel: string | null | undefined,
      inSlot: (p: PromoOption) => boolean,
    ): PromoOption | null => {
      if (sel === null) return null;
      if (sel === undefined) {
        return (
          eligible
            .filter(inSlot)
            .sort(
              (a, b) => b.itemDiscount + b.deliveryDiscount - (a.itemDiscount + a.deliveryDiscount),
            )[0] ?? null
        );
      }
      const chosen = promos.find((p) => p.promoId === sel && inSlot(p));
      if (chosen?.eligible) return chosen;
      rejections.push(
        chosen
          ? { promoId: chosen.promoId, reason: chosen.reason!, message: chosen.message! }
          : { promoId: sel, reason: 'NOT_FOUND', message: 'Promo tidak ditemukan.' },
      );
      return null;
    };
    const applied = pick(orderSel, (p) => !isDelivery(p));
    const appliedDelivery = pick(deliverySel, isDelivery);
    const rejectedPromo = rejections[0] ?? null;

    const itemDiscount = applied?.itemDiscount ?? 0;
    const deliveryDiscount = appliedDelivery?.deliveryDiscount ?? 0;
    return {
      lines,
      originalSubtotal,
      subtotal,
      promos,
      appliedPromoId: applied?.promoId ?? null,
      appliedDeliveryPromoId: appliedDelivery?.promoId ?? null,
      rejectedPromo,
      itemDiscount,
      deliveryFee: input.deliveryFee,
      deliveryDiscount,
      total: Math.max(0, subtotal - itemDiscount + input.deliveryFee - deliveryDiscount),
      specialPromoIds: [
        ...new Set(lines.map((l) => l.specialPromoId).filter((x): x is string => !!x)),
      ],
    };
  }

  private applySpecialPrices(input: QuoteInput): QuoteLine[] {
    const live = input.itemPromos.filter(
      (p) => p.type === 'ITEM_PRICE' && liveCheck(p, input.at, input.usage.get(p.id)) === null,
    );
    return input.items.map((item) => {
      let best: { price: number; promoId: string } | null = null;
      for (const p of live) {
        const special = p.items.get(item.menuItemId);
        if (special != null && special < item.price && (!best || special < best.price)) {
          best = { price: special, promoId: p.id };
        }
      }
      const effective = best?.price ?? item.price;
      return {
        menuItemId: item.menuItemId,
        name: item.name,
        qty: item.qty,
        unitPrice: item.price,
        effectiveUnitPrice: effective,
        specialPromoId: best?.promoId ?? null,
        lineTotal: effective * item.qty,
      };
    });
  }

  private evaluate(
    promo: PromoRule,
    lines: QuoteLine[],
    subtotal: number,
    input: QuoteInput,
  ): PromoOption {
    const option = (
      eligible: boolean,
      reason: IneligibleReason | null,
      extra: Partial<Pick<PromoOption, 'shortfall' | 'itemDiscount' | 'deliveryDiscount'>> = {},
    ): PromoOption => ({
      promoId: promo.id,
      title: promo.title,
      type: promo.type,
      eligible,
      reason,
      message: reason ? reasonMessage(reason, extra.shortfall ?? 0) : null,
      shortfall: extra.shortfall ?? 0,
      itemDiscount: extra.itemDiscount ?? 0,
      deliveryDiscount: extra.deliveryDiscount ?? 0,
      percent: promo.percent,
      amount: promo.amount,
      maxDiscount: promo.maxDiscount,
      minSubtotal: promo.minSubtotal,
      scope: promo.scope,
      stackWithSpecialPrice: promo.stackWithSpecialPrice,
      customerLimit: promo.customerLimit,
      endsAt: promo.endsAt,
    });

    const live = liveCheck(promo, input.at, input.usage.get(promo.id));
    if (live) return option(false, live);

    if (promo.type === 'DELIVERY_FEE') {
      if (subtotal < promo.minSubtotal) {
        return option(false, 'MIN_SUBTOTAL', { shortfall: promo.minSubtotal - subtotal });
      }
      const deliveryDiscount = Math.min(promo.amount ?? 0, input.deliveryFee);
      return deliveryDiscount > 0
        ? option(true, null, { deliveryDiscount })
        : option(false, 'NO_ELIGIBLE_ITEMS');
    }

    // PCT / NOMINAL: dasar = menu dalam cakupan, tanpa menu berharga spesial (kecuali boleh digabung).
    const base = sum(
      lines
        .filter((l) => promo.scope === 'ALL' || promo.items.has(l.menuItemId))
        .filter((l) => promo.stackWithSpecialPrice || l.specialPromoId === null)
        .map((l) => l.lineTotal),
    );
    if (base <= 0) return option(false, 'NO_ELIGIBLE_ITEMS');
    if (base < promo.minSubtotal) {
      return option(false, 'MIN_SUBTOTAL', { shortfall: promo.minSubtotal - base });
    }
    const itemDiscount = cartDiscount(promo, base);
    return itemDiscount > 0
      ? option(true, null, { itemDiscount })
      : option(false, 'NO_ELIGIBLE_ITEMS');
  }
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
