import type { LineInput } from '@/modules/ledger/ledger-rules';

export interface SplitInput {
  /** Setelah harga spesial. */
  subtotal: number;
  itemDiscount: number;
  deliveryFee: number;
  /** Potongan ongkir promo platform — ditanggung platform. */
  deliveryDiscount: number;
  /** Komisi warung, persen dari (subtotal − diskon warung). */
  commissionPct: number;
  /** Potongan kurir, persen dari ongkir penuh. */
  courierCutPct: number;
}

export interface OrderSplit {
  total: number;
  merchantEarning: number;
  courierEarning: number;
  /** total − warung − kurir. Bisa negatif bila potongan ongkir platform > komisi + potongan kurir. */
  platformEarning: number;
  commission: number;
  courierCut: number;
}

const pctOf = (amount: number, pct: number) => Math.round((amount * pct) / 100);

/**
 * Pembagian hasil (task.md Fase 6):
 * - warung = subtotal setelah diskon − komisi 10% (diskon warung ditanggung warung),
 * - kurir = ongkir − potongan 10% (dihitung dari ongkir penuh; potongan ongkir ditanggung platform),
 * - sisanya ke COMMISSION.
 */
export function splitOrder(i: SplitInput): OrderSplit {
  for (const [k, v] of Object.entries(i)) {
    if (!Number.isInteger(v) || v < 0) throw new Error(`${k} harus integer ≥ 0`);
  }
  if (i.itemDiscount > i.subtotal || i.deliveryDiscount > i.deliveryFee) {
    throw new Error('Diskon melebihi nilai yang didiskon');
  }
  const itemsNet = i.subtotal - i.itemDiscount;
  const total = itemsNet + i.deliveryFee - i.deliveryDiscount;
  const commission = pctOf(itemsNet, i.commissionPct);
  const courierCut = pctOf(i.deliveryFee, i.courierCutPct);
  const merchantEarning = itemsNet - commission;
  const courierEarning = i.deliveryFee - courierCut;
  return {
    total,
    merchantEarning,
    courierEarning,
    platformEarning: total - merchantEarning - courierEarning,
    commission,
    courierCut,
  };
}

/** Baris jurnal ORDER_SETTLED: DITAHAN pelanggan → warung, kurir, komisi (baris Rp0 dilewati). */
export function settlementLines(o: {
  customerId: string;
  merchantId: string;
  courierId: string;
  total: number;
  merchantEarning: number;
  courierEarning: number;
  platformEarning: number;
}): LineInput[] {
  const lines: LineInput[] = [
    { account: { userId: o.customerId, type: 'USER_HELD' }, debit: o.total },
    { account: { userId: o.merchantId, type: 'USER_AVAILABLE' }, credit: o.merchantEarning },
    { account: { userId: o.courierId, type: 'USER_AVAILABLE' }, credit: o.courierEarning },
    o.platformEarning >= 0
      ? { account: { system: 'COMMISSION' }, credit: o.platformEarning }
      : { account: { system: 'COMMISSION' }, debit: -o.platformEarning },
  ];
  return lines.filter((l) => (l.debit ?? 0) + (l.credit ?? 0) > 0);
}
