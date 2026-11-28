import { Injectable } from '@nestjs/common';
import { DAY_MS, wibParts } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { Prisma } from '@/infrastructure/prisma/generated/client';
import { CANCELLED_STATUSES } from '@/modules/orders/order-state-machine';
import { PARCEL_CANCELLED } from '@/modules/parcels/parcel-rules';
import { ShopsService } from '@/modules/shops/shops.service';
import { CourierPresenceService } from '@/modules/tracking/courier-presence.service';
import { UsersService } from '@/modules/users/users.service';

const WIB = Prisma.sql`interval '7 hours'`;
const pct = (now: number, before: number) =>
  before > 0 ? Math.round(((now - before) / before) * 100) : null;

/** A01 Ringkasan: KPI hari ini (WIB), antrean "Perlu tindakan", grafik 7 hari, sebaran, aktivitas. */
@Injectable()
export class AdminDashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly shops: ShopsService,
    private readonly presence: CourierPresenceService,
    private readonly users: UsersService,
  ) {}

  async summary(now: Date = new Date()) {
    const today = new Date(wibParts(now).midnightMs);
    const lastWeekStart = new Date(today.getTime() - 7 * DAY_MS);
    const lastWeekNow = new Date(now.getTime() - 7 * DAY_MS);
    const weekStart = new Date(today.getTime() - 6 * DAY_MS);

    const [
      valueToday,
      valueLastWeek,
      ordersToday,
      commissionToday,
      commissionLastWeek,
      shopsOpen,
      couriersOnline,
      queue,
      chart,
      distribution,
      activity,
    ] = await Promise.all([
      this.value(today, now),
      this.value(lastWeekStart, lastWeekNow),
      this.counts(today, now),
      this.commission(today, now),
      this.commission(lastWeekStart, lastWeekNow),
      this.shops.countOpenNow(now),
      this.presence.onlineCount(),
      this.queue(now),
      this.chart(weekStart),
      this.distribution(today),
      this.activity(),
    ]);

    const waiting =
      queue.verifications.count +
      queue.topups.count +
      queue.withdrawals.count +
      queue.tickets.count;
    return {
      generatedAt: now,
      headline: { waiting, urgentTickets: queue.tickets.highPriority },
      kpi: {
        transactionValue: { today: valueToday, changePct: pct(valueToday, valueLastWeek) },
        orders: {
          today: ordersToday.food + ordersToday.parcel,
          food: ordersToday.food,
          parcel: ordersToday.parcel,
        },
        commission: { today: commissionToday, changePct: pct(commissionToday, commissionLastWeek) },
        partnersOnline: { shopsOpen, couriersOnline },
      },
      queue,
      chart7d: chart,
      distribution,
      recentActivity: activity,
    };
  }

  /** Nilai transaksi (makanan + kirim barang, tanpa yang batal) berdasarkan waktu dibuat. */
  private async value(from: Date, to: Date): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ v: bigint | null }[]>`
      SELECT
        (SELECT COALESCE(SUM(total), 0) FROM orders
          WHERE created_at >= ${from} AND created_at < ${to}
            AND status::text NOT IN (${Prisma.join([...CANCELLED_STATUSES])}))
      + (SELECT COALESCE(SUM(total), 0) FROM parcels
          WHERE created_at >= ${from} AND created_at < ${to}
            AND status::text NOT IN (${Prisma.join([...PARCEL_CANCELLED])})) AS v`;
    return Number(rows[0]?.v ?? 0);
  }

  private async counts(from: Date, to: Date): Promise<{ food: number; parcel: number }> {
    const [food, parcel] = await Promise.all([
      this.prisma.order.count({ where: { createdAt: { gte: from, lt: to } } }),
      this.prisma.parcel.count({ where: { createdAt: { gte: from, lt: to } } }),
    ]);
    return { food, parcel };
  }

  /**
   * Komisi dari pesanan/kiriman yang selesai (jurnal settlement di akun COMMISSION). Kompensasi,
   * penyesuaian, dan refund yang ditanggung platform tidak dihitung sebagai "komisi".
   */
  private async commission(from: Date, to: Date): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ v: bigint | null }[]>`
      SELECT COALESCE(SUM(l.credit - l.debit), 0) AS v
      FROM journal_lines l
      JOIN ledger_accounts a ON a.id = l.account_id
      JOIN journal_entries e ON e.id = l.entry_id
      WHERE a.type = 'COMMISSION' AND e.type IN ('ORDER_SETTLED', 'PARCEL_SETTLED')
        AND l.created_at >= ${from} AND l.created_at < ${to}`;
    return Number(rows[0]?.v ?? 0);
  }

  private async queue(now: Date) {
    const [verif, topups, withdrawals, tickets, highTickets] = await Promise.all([
      this.prisma.partnerApplication.aggregate({
        where: { status: 'REVIEW' },
        _count: true,
        _min: { submittedAt: true },
      }),
      this.prisma.topupRequest.aggregate({
        where: { status: 'AWAITING_REVIEW' },
        _count: true,
        _sum: { totalAmount: true },
        _min: { proofSubmittedAt: true },
      }),
      this.prisma.withdrawal.aggregate({
        where: { status: 'REQUESTED' },
        _count: true,
        _sum: { amount: true },
        _min: { createdAt: true, dueAt: true },
      }),
      this.prisma.supportTicket.aggregate({
        where: { status: { not: 'RESOLVED' } },
        _count: true,
        _min: { slaDueAt: true },
      }),
      this.prisma.supportTicket.count({ where: { status: { not: 'RESOLVED' }, priority: 'HIGH' } }),
    ]);
    const ageMin = (d: Date | null | undefined) =>
      d ? Math.max(0, Math.round((now.getTime() - d.getTime()) / 60_000)) : null;
    return {
      verifications: { count: verif._count, oldestMinutes: ageMin(verif._min.submittedAt) },
      topups: {
        count: topups._count,
        amount: topups._sum.totalAmount ?? 0,
        oldestMinutes: ageMin(topups._min.proofSubmittedAt),
      },
      withdrawals: {
        count: withdrawals._count,
        amount: withdrawals._sum.amount ?? 0,
        oldestMinutes: ageMin(withdrawals._min.createdAt),
        nearestDueAt: withdrawals._min.dueAt,
      },
      tickets: {
        count: tickets._count,
        highPriority: highTickets,
        nearestSlaAt: tickets._min.slaDueAt,
      },
    };
  }

  /** Nilai transaksi 7 hari per hari WIB, dipisah makanan & kirim barang. */
  private async chart(from: Date) {
    const rows = await this.prisma.$queryRaw<{ day: Date; kind: string; v: bigint }[]>`
      SELECT date_trunc('day', created_at + ${WIB}) AS day, 'FOOD' AS kind, SUM(total) AS v
      FROM orders WHERE created_at >= ${from} AND status::text NOT IN (${Prisma.join([...CANCELLED_STATUSES])})
      GROUP BY 1
      UNION ALL
      SELECT date_trunc('day', created_at + ${WIB}), 'PARCEL', SUM(total)
      FROM parcels WHERE created_at >= ${from} AND status::text NOT IN (${Prisma.join([...PARCEL_CANCELLED])})
      GROUP BY 1`;
    return Array.from({ length: 7 }, (_, i) => {
      const day = new Date(from.getTime() + i * DAY_MS);
      const key = wibParts(day).date;
      const sum = (kind: string) =>
        Number(
          rows.find((r) => r.kind === kind && r.day.toISOString().slice(0, 10) === key)?.v ?? 0,
        );
      return { date: key, food: sum('FOOD'), parcel: sum('PARCEL') };
    });
  }

  /** "Sebaran pesanan" hari ini per area (titik antar di dalam poligon). */
  private async distribution(from: Date) {
    const rows = await this.prisma.$queryRaw<{ area: string; n: bigint }[]>`
      SELECT sa.name AS area, count(*) AS n
      FROM (
        SELECT delivery_lat AS lat, delivery_lng AS lng FROM orders WHERE created_at >= ${from}
        UNION ALL
        SELECT drop_lat, drop_lng FROM parcels WHERE created_at >= ${from}
      ) p
      JOIN service_areas sa ON sa.polygon IS NOT NULL
        AND ST_Contains(sa.polygon, ST_SetSRID(ST_MakePoint(p.lng, p.lat), 4326))
      GROUP BY sa.name ORDER BY n DESC`;
    return rows.map((r) => ({ area: r.area, orders: Number(r.n) }));
  }

  private async activity() {
    const logs = await this.prisma.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 10 });
    const ids = [...new Set(logs.map((l) => l.actorId))];
    const users = await Promise.all(ids.map((id) => this.users.findById(id)));
    const name = new Map(ids.map((id, i) => [id, users[i]?.name ?? id]));
    return logs.map((l) => ({
      id: l.id,
      action: l.action,
      entityType: l.entityType,
      entityId: l.entityId,
      actor: name.get(l.actorId) ?? l.actorId,
      after: l.after,
      createdAt: l.createdAt,
    }));
  }
}
