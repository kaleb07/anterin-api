import { Injectable, NotFoundException } from '@nestjs/common';
import { type Paginated, paginate } from '@/common/dto/pagination.dto';
import { DAY_MS, wibDateStart } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { Prisma } from '@/infrastructure/prisma/generated/client';
import { shortName, statusLabel, timeline } from '@/modules/orders/order-presenter';
import { ACTIVE_STATUSES, CANCELLED_STATUSES } from '@/modules/orders/order-state-machine';
import { OrdersQueryService } from '@/modules/orders/orders-query.service';
import { PARCEL_ACTIVE, PARCEL_CANCELLED } from '@/modules/parcels/parcel-rules';
import { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
import { TicketsService } from '@/modules/tickets/tickets.service';
import { UsersService } from '@/modules/users/users.service';

export type StatusGroup = 'ACTIVE' | 'DONE' | 'CANCELLED';

export interface AdminOrderRow {
  type: 'FOOD' | 'PARCEL';
  id: string;
  code: string;
  customerName: string;
  partner: string;
  courierName: string | null;
  status: string;
  statusLabel: string;
  total: number;
  createdAt: Date;
}

/** A06 Pesanan: semua pesanan makanan & kiriman, pencarian kode/nama/HP, detail aliran dana. */
@Injectable()
export class AdminOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersQueryService,
    private readonly parcels: ParcelsQueryService,
    private readonly tickets: TicketsService,
    private readonly users: UsersService,
  ) {}

  async list(q: {
    type?: 'FOOD' | 'PARCEL';
    status?: StatusGroup;
    q?: string;
    from?: string;
    to?: string;
    page: number;
    limit: number;
    skip: number;
  }): Promise<Paginated<AdminOrderRow>> {
    const statusFilter = (active: readonly string[], cancelled: readonly string[]) =>
      q.status === 'ACTIVE'
        ? Prisma.sql`AND x.status IN (${Prisma.join([...active])})`
        : q.status === 'DONE'
          ? Prisma.sql`AND x.status = 'DELIVERED'`
          : q.status === 'CANCELLED'
            ? Prisma.sql`AND x.status IN (${Prisma.join([...cancelled])})`
            : Prisma.empty;
    const term = q.q ? `%${q.q.replace(/[%_]/g, '')}%` : null;
    const search = term
      ? Prisma.sql`AND (x.code ILIKE ${term} OR x.name ILIKE ${term} OR coalesce(x.phone, '') ILIKE ${term})`
      : Prisma.empty;
    const from = q.from ? wibDateStart(q.from) : null;
    const to = q.to ? new Date(wibDateStart(q.to).getTime() + DAY_MS) : null;
    const range = Prisma.sql`${from ? Prisma.sql`AND x.created_at >= ${from}` : Prisma.empty}
      ${to ? Prisma.sql`AND x.created_at < ${to}` : Prisma.empty}`;

    const food = Prisma.sql`
      SELECT x.id, 'FOOD' AS kind, x.created_at FROM (
        SELECT o.id, o.code, o.status::text AS status, o.created_at, u.name, u.phone
        FROM orders o JOIN users u ON u.id = o.customer_id
      ) x WHERE true ${statusFilter(ACTIVE_STATUSES, CANCELLED_STATUSES)} ${search} ${range}`;
    const parcel = Prisma.sql`
      SELECT x.id, 'PARCEL' AS kind, x.created_at FROM (
        SELECT p.id, p.code, p.status::text AS status, p.created_at, u.name, u.phone
        FROM parcels p JOIN users u ON u.id = p.sender_id
      ) x WHERE true ${statusFilter(PARCEL_ACTIVE, PARCEL_CANCELLED)} ${search} ${range}`;
    const union =
      q.type === 'FOOD'
        ? food
        : q.type === 'PARCEL'
          ? parcel
          : Prisma.sql`${food} UNION ALL ${parcel}`;

    const [rows, count] = await Promise.all([
      this.prisma.$queryRaw<{ id: string; kind: 'FOOD' | 'PARCEL' }[]>`
        SELECT id, kind FROM (${union}) h ORDER BY created_at DESC, id DESC LIMIT ${q.limit} OFFSET ${q.skip}`,
      this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM (${union}) h`,
    ]);
    const ids = (k: 'FOOD' | 'PARCEL') => rows.filter((r) => r.kind === k).map((r) => r.id);
    const [orders, parcels] = await Promise.all([
      this.orders.byIds(ids('FOOD')),
      this.parcels.byIds(ids('PARCEL')),
    ]);
    const names = await this.names([
      ...orders.flatMap((o) => [o.customerId, o.courierId]),
      ...parcels.flatMap((p) => [p.senderId, p.courierId]),
    ]);
    const byId = new Map<string, AdminOrderRow>();
    for (const o of orders) {
      byId.set(o.id, {
        type: 'FOOD',
        id: o.id,
        code: o.code,
        customerName: names.get(o.customerId) ?? '',
        partner: o.shopName,
        courierName: o.courierId ? (names.get(o.courierId) ?? null) : null,
        status: o.status,
        statusLabel: statusLabel(o.status, 'CUSTOMER'),
        total: o.total,
        createdAt: o.createdAt,
      });
    }
    for (const p of parcels) {
      byId.set(p.id, {
        type: 'PARCEL',
        id: p.id,
        code: p.code,
        customerName: names.get(p.senderId) ?? '',
        partner: 'Kirim barang',
        courierName: p.courierId ? (names.get(p.courierId) ?? null) : null,
        status: p.status,
        statusLabel: this.parcels.statusLabel(p.status),
        total: p.total,
        createdAt: p.createdAt,
      });
    }
    return paginate(
      rows.map((r) => byId.get(r.id)).filter((x): x is AdminOrderRow => !!x),
      Number(count[0]?.n ?? 0),
      q,
    );
  }

  /** Detail (A06): timeline, "Aliran dana", jurnal ledger terkait, tiket. */
  async detail(type: 'FOOD' | 'PARCEL', id: string) {
    const subjectType = type === 'FOOD' ? 'order' : 'parcel';
    const tickets = await this.tickets.forSubject(subjectType, id);
    const journal = await this.prisma.journalEntry.findMany({
      where: { referenceId: { in: [id, ...tickets.map((t) => t.id)] } },
      include: { lines: { include: { account: { select: { type: true, userId: true } } } } },
      orderBy: { createdAt: 'asc' },
    });
    const refunded = journal
      .filter((e) =>
        ['ORDER_REFUND', 'ORDER_ADJUSTED', 'PARCEL_REFUND', 'TICKET_REFUND'].includes(e.type),
      )
      .reduce((s, e) => s + e.lines.reduce((x, l) => x + l.debit, 0), 0);

    if (type === 'FOOD') {
      const o = (await this.orders.byIds([id]))[0];
      if (!o) throw new NotFoundException();
      const names = await this.names([o.customerId, o.courierId]);
      return {
        type,
        id: o.id,
        code: o.code,
        status: o.status,
        statusLabel: statusLabel(o.status, 'CUSTOMER'),
        customer: { id: o.customerId, name: names.get(o.customerId) ?? '' },
        partner: { shopId: o.shopId, name: o.shopName },
        courier: o.courierId ? { id: o.courierId, name: names.get(o.courierId) ?? '' } : null,
        items: o.items.map((i) => ({
          id: i.id,
          name: i.name,
          qty: i.qty,
          lineTotal: i.lineTotal,
          removed: i.removedAt !== null,
          photoUrl: this.orders.itemPhotoUrl(i),
        })),
        timeline: timeline(o),
        funds: {
          paid: o.total,
          status: fundStatus(o.status, (ACTIVE_STATUSES as readonly string[]).includes(o.status)),
          merchantShare: o.merchantEarning,
          courierShare: o.courierEarning,
          commission: o.platformEarning,
          commissionPct: o.commissionPct,
          courierCutPct: o.courierCutPct,
          refunded,
        },
        ledger: journal.map(entryView),
        tickets: tickets.map((t) => ({ id: t.id, code: t.code, title: t.title, status: t.status })),
        createdAt: o.createdAt,
      };
    }
    const p = (await this.parcels.byIds([id]))[0];
    if (!p) throw new NotFoundException();
    const names = await this.names([p.senderId, p.courierId]);
    return {
      type,
      id: p.id,
      code: p.code,
      status: p.status,
      statusLabel: this.parcels.statusLabel(p.status),
      customer: { id: p.senderId, name: names.get(p.senderId) ?? '' },
      partner: null,
      courier: p.courierId ? { id: p.courierId, name: names.get(p.courierId) ?? '' } : null,
      items: [],
      timeline: [
        { step: 'CREATED', at: p.createdAt },
        { step: 'ASSIGNED', at: p.assignedAt },
        { step: 'PICKED_UP', at: p.pickedUpAt },
        { step: 'IN_TRANSIT', at: p.inTransitAt },
        { step: 'DELIVERED', at: p.deliveredAt },
        ...(p.cancelledAt ? [{ step: 'CANCELLED', at: p.cancelledAt }] : []),
      ],
      funds: {
        paid: p.total,
        status: fundStatus(p.status, (PARCEL_ACTIVE as readonly string[]).includes(p.status)),
        merchantShare: 0,
        courierShare: p.courierEarning,
        commission: p.platformEarning,
        commissionPct: 0,
        courierCutPct: p.courierCutPct,
        refunded,
      },
      ledger: journal.map(entryView),
      tickets: tickets.map((t) => ({ id: t.id, code: t.code, title: t.title, status: t.status })),
      createdAt: p.createdAt,
    };
  }

  /** Pencarian global admin: kode pesanan, nama, email, atau no. HP. */
  async search(q: string) {
    const term = `%${q.replace(/[%_]/g, '')}%`;
    const digits = q.replace(/\D/g, '');
    const [orders, parcels, users] = await Promise.all([
      this.prisma.order.findMany({
        where: { code: { contains: q, mode: 'insensitive' } },
        take: 5,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.parcel.findMany({
        where: { code: { contains: q, mode: 'insensitive' } },
        take: 5,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.$queryRaw<
        { id: string; name: string; email: string; role: string; status: string }[]
      >`
        SELECT id, name, email, role::text, status::text FROM users
        WHERE name ILIKE ${term} OR email ILIKE ${term} ${digits.length >= 4 ? Prisma.sql`OR phone LIKE ${`%${digits}%`}` : Prisma.empty}
        ORDER BY created_at DESC LIMIT 5`,
    ]);
    return {
      orders: [
        ...orders.map((o) => ({
          type: 'FOOD' as const,
          id: o.id,
          code: o.code,
          status: o.status,
          total: o.total,
        })),
        ...parcels.map((p) => ({
          type: 'PARCEL' as const,
          id: p.id,
          code: p.code,
          status: p.status,
          total: p.total,
        })),
      ],
      users,
    };
  }

  private async names(ids: (string | null)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const users = await Promise.all(unique.map((id) => this.users.findById(id)));
    return new Map(unique.map((id, i) => [id, shortName(users[i]?.name ?? '')]));
  }
}

function fundStatus(status: string, active: boolean): 'HELD' | 'SETTLED' | 'REFUNDED' {
  if (active) return 'HELD';
  return status === 'DELIVERED' ? 'SETTLED' : 'REFUNDED';
}

function entryView(e: {
  id: string;
  type: string;
  description: string;
  createdAt: Date;
  lines: { debit: number; credit: number; account: { type: string; userId: string | null } }[];
}) {
  return {
    id: e.id,
    type: e.type,
    description: e.description,
    createdAt: e.createdAt,
    lines: e.lines.map((l) => ({
      account: l.account.type,
      userId: l.account.userId,
      debit: l.debit,
      credit: l.credit,
    })),
  };
}
