import { Injectable } from '@nestjs/common';
import { DAY_MS, toWibDate, wibDateStart } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { SettingsService } from '@/modules/settings/settings.service';
import { ShopsService } from '@/modules/shops/shops.service';
import type {
  SalesPeriod,
  SalesReportResponse,
  SalesTopItemResponse,
} from './dto/sales-report.dto';

const PERIOD_DAYS: Record<SalesPeriod, number> = { TODAY: 1, '7D': 7, '30D': 30 };
const TOP_ITEMS = 5;

export interface SalesRange {
  /** "YYYY-MM-DD" WIB, inklusif. */
  from: string;
  to: string;
  /** [start, end) dalam UTC: 00:00 WIB `from` s.d. 00:00 WIB setelah `to`. */
  start: Date;
  end: Date;
  dates: string[];
}

/** Satu baris agregat per (tanggal WIB, persen komisi). */
export interface SalesDayRow {
  day: string;
  commissionPct: number;
  orders: number;
  gross: number;
  net: number;
}

export function salesRange(period: SalesPeriod, now: Date): SalesRange {
  const to = toWibDate(now);
  const end = wibDateStart(to).getTime() + DAY_MS;
  const days = PERIOD_DAYS[period];
  const start = end - days * DAY_MS;
  const dates = Array.from({ length: days }, (_, i) => toWibDate(new Date(start + i * DAY_MS)));
  return { from: dates[0], to, start: new Date(start), end: new Date(end), dates };
}

/** Bentuk respons dari baris agregat: total, seri harian terisi nol, persen komisi terbanyak. */
export function buildSalesReport(
  period: SalesPeriod,
  range: SalesRange,
  rows: SalesDayRow[],
  topItems: SalesTopItemResponse[],
  currentCommissionPct: number,
): SalesReportResponse {
  const byDay = new Map<string, { net: number; orders: number }>();
  const byPct = new Map<number, number>();
  let grossSales = 0;
  let netEarnings = 0;
  let completedOrders = 0;
  for (const r of rows) {
    grossSales += r.gross;
    netEarnings += r.net;
    completedOrders += r.orders;
    const d = byDay.get(r.day) ?? { net: 0, orders: 0 };
    byDay.set(r.day, { net: d.net + r.net, orders: d.orders + r.orders });
    byPct.set(r.commissionPct, (byPct.get(r.commissionPct) ?? 0) + r.orders);
  }
  // Persen paling sering (seri → persen yang lebih kecil); tanpa pesanan → tarif saat ini.
  const commissionPct =
    [...byPct.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? currentCommissionPct;
  return {
    period,
    from: range.from,
    to: range.to,
    commissionPct,
    totals: {
      grossSales,
      commission: grossSales - netEarnings,
      netEarnings,
      completedOrders,
      averageOrder: completedOrders > 0 ? Math.round(grossSales / completedOrders) : 0,
    },
    series: range.dates.map((date) => ({
      date,
      netEarnings: byDay.get(date)?.net ?? 0,
      orders: byDay.get(date)?.orders ?? 0,
    })),
    topItems,
  };
}

/**
 * Laporan penjualan warung (M14): hanya pesanan DELIVERED, dikelompokkan per tanggal WIB dari
 * `delivered_at`. Dua kueri ber-GROUP BY (harian × persen komisi, dan menu terlaris).
 */
@Injectable()
export class SalesReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly shops: ShopsService,
    private readonly settings: SettingsService,
  ) {}

  async forMerchant(
    ownerId: string,
    period: SalesPeriod,
    now: Date = new Date(),
  ): Promise<SalesReportResponse> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    const range = salesRange(period, now);
    const [days, top, fees] = await Promise.all([
      this.prisma.$queryRaw<
        { day: string; commission_pct: number; orders: number; gross: bigint; net: bigint }[]
      >`
        SELECT to_char(o.delivered_at + interval '7 hours', 'YYYY-MM-DD') AS day,
               o.commission_pct,
               COUNT(*)::int AS orders,
               SUM(o.subtotal - o.item_discount)::bigint AS gross,
               SUM(o.merchant_earning)::bigint AS net
        FROM orders o
        WHERE o.shop_id = ${shopId} AND o.status = 'DELIVERED'
          AND o.delivered_at >= ${range.start} AND o.delivered_at < ${range.end}
        GROUP BY 1, 2`,
      this.prisma.$queryRaw<{ menu_item_id: string; name: string; qty: bigint }[]>`
        SELECT oi.menu_item_id,
               (array_agg(oi.name ORDER BY o.delivered_at DESC))[1] AS name,
               SUM(oi.qty)::bigint AS qty
        FROM orders o
        JOIN order_items oi ON oi.order_id = o.id
        WHERE o.shop_id = ${shopId} AND o.status = 'DELIVERED'
          AND o.delivered_at >= ${range.start} AND o.delivered_at < ${range.end}
          AND oi.removed_at IS NULL
        GROUP BY oi.menu_item_id
        ORDER BY 3 DESC, 2 ASC
        LIMIT ${TOP_ITEMS}`,
      this.settings.get('finance.fees'),
    ]);
    return buildSalesReport(
      period,
      range,
      days.map((d) => ({
        day: d.day,
        commissionPct: Number(d.commission_pct),
        orders: Number(d.orders),
        gross: Number(d.gross),
        net: Number(d.net),
      })),
      top.map((t) => ({ menuItemId: t.menu_item_id, name: t.name, qty: Number(t.qty) })),
      fees.merchantCommissionPct,
    );
  }
}
