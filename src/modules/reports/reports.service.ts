import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { isPrismaKnownError } from '@/common/filters/prisma-error.mapper';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { SupportTicket } from '@/infrastructure/prisma/generated/client';
import type { TicketCategory, TicketResolution } from '@/infrastructure/prisma/generated/enums';
import { AuditService } from '@/modules/audit/audit.service';
import { LedgerService } from '@/modules/ledger/ledger.service';
import { NotificationsService, rupiah } from '@/modules/notifications/notifications.service';
import { shortName } from '@/modules/orders/order-presenter';
import { ACTIVE_STATUSES } from '@/modules/orders/order-state-machine';
import { OrdersQueryService } from '@/modules/orders/orders-query.service';
import { OrdersService } from '@/modules/orders/orders.service';
import { PARCEL_ACTIVE } from '@/modules/parcels/parcel-rules';
import { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
import { ParcelsService } from '@/modules/parcels/parcels.service';
import { ShopsService } from '@/modules/shops/shops.service';
import { TicketsService } from '@/modules/tickets/tickets.service';
import { UploadsService } from '@/modules/uploads/uploads.service';
import { UsersService } from '@/modules/users/users.service';
import {
  CATEGORY_RULES,
  type Funder,
  type JobKind,
  REPORT_WINDOW_MS,
  type ReporterRole,
  refundCap,
  refundShares,
} from './report-categories';

interface JobView {
  kind: JobKind;
  id: string;
  code: string;
  status: string;
  total: number;
  deliveredAt: Date | null;
  customerId: string;
  merchantId: string | null;
  courierId: string | null;
  shopName: string | null;
  active: boolean;
  items: { id: string; name: string; qty: number; lineTotal: number; removed: boolean }[];
}

export interface ResolveInput {
  action: TicketResolution;
  amount?: number;
  fundedBy?: Funder;
  internalNote?: string;
  message?: string;
}

/**
 * Laporan kendala & keputusan admin (06e/06f, M13, K07, A05). Laporan → tiket; admin memutuskan
 * refund (penuh/sebagian, penanggung dipilih), menyelesaikan, atau membatalkan pesanan — semua lewat
 * ledger & audit log.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tickets: TicketsService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly orders: OrdersService,
    private readonly ordersQuery: OrdersQueryService,
    private readonly parcels: ParcelsService,
    private readonly parcelsQuery: ParcelsQueryService,
    private readonly shops: ShopsService,
    private readonly uploads: UploadsService,
    private readonly users: UsersService,
  ) {}

  // ───────────── Membuat laporan ─────────────

  /** 06e – pelanggan, maks 7 hari setelah selesai. */
  async reportAsCustomer(
    userId: string,
    kind: JobKind,
    jobId: string,
    dto: {
      category: TicketCategory;
      itemIds?: string[];
      description: string;
      photoPublicIds?: string[];
    },
    now: Date = new Date(),
  ): Promise<SupportTicket> {
    const job = await this.job(kind, jobId);
    if (!job || job.customerId !== userId) throw new NotFoundException();
    const rule = this.rule(dto.category, 'CUSTOMER', kind);
    if (job.status !== 'DELIVERED' || !job.deliveredAt) throw this.notAllowed('NOT_DELIVERED');
    if (now.getTime() - job.deliveredAt.getTime() > REPORT_WINDOW_MS)
      throw this.notAllowed('WINDOW_CLOSED');

    const photos = dto.photoPublicIds ?? [];
    if (rule.photoRequired && !photos.length) {
      throw this.invalid('photoPublicIds', 'Foto bukti wajib untuk jenis kendala ini.');
    }
    let itemIds: string[] = [];
    let requestedRefund: number | null = null;
    if (kind === 'FOOD' && rule.itemsRequired) {
      itemIds = [...new Set(dto.itemIds ?? [])];
      const items = job.items.filter((i) => itemIds.includes(i.id) && !i.removed);
      if (!itemIds.length || items.length !== itemIds.length) {
        throw this.invalid('itemIds', 'Pilih item yang bermasalah dari pesanan ini.');
      }
      requestedRefund = Math.min(
        items.reduce((s, i) => s + i.lineTotal, 0),
        job.total,
      );
    } else if (
      dto.category === 'NOT_RECEIVED' ||
      (kind === 'PARCEL' && dto.category === 'DAMAGED')
    ) {
      requestedRefund = job.total;
    }
    return this.createTicket(userId, 'CUSTOMER', job, dto.category, dto.description, photos, {
      itemIds,
      requestedRefund,
    });
  }

  /** M13 – warung, selama pesanan berjalan ("Menu habis" ditangani lewat hapus item). */
  async reportAsMerchant(
    ownerId: string,
    orderId: string,
    dto: { category: TicketCategory; description?: string },
  ): Promise<SupportTicket> {
    const job = await this.job('FOOD', orderId);
    if (!job || job.merchantId !== ownerId) throw new NotFoundException();
    this.rule(dto.category, 'MERCHANT', 'FOOD');
    if (!job.active) throw this.notAllowed('NOT_ACTIVE');
    return this.createTicket(ownerId, 'MERCHANT', job, dto.category, dto.description ?? '', [], {});
  }

  /** K07 – kurir, untuk pekerjaan yang sedang dibawanya. */
  async reportAsCourier(
    courierId: string,
    kind: JobKind,
    jobId: string,
    dto: { category: TicketCategory; description?: string; photoPublicId?: string },
  ): Promise<SupportTicket> {
    const job = await this.job(kind, jobId);
    if (!job || job.courierId !== courierId) throw new NotFoundException();
    this.rule(dto.category, 'COURIER', kind);
    if (!job.active) throw this.notAllowed('NOT_ACTIVE');
    return this.createTicket(
      courierId,
      'COURIER',
      job,
      dto.category,
      dto.description ?? '',
      dto.photoPublicId ? [dto.photoPublicId] : [],
      {},
    );
  }

  async listMine(userId: string, q: { page: number; limit: number; skip: number }) {
    const page = await this.tickets.listByReporter(userId, q);
    return { ...page, items: page.items.map((t) => this.toReporterView(t)) };
  }

  async getMine(userId: string, id: string) {
    const t = await this.tickets.get(id);
    if (t.reporterId !== userId) throw new NotFoundException();
    return this.toReporterView(t);
  }

  // ───────────── Admin (A05) ─────────────

  async adminList(q: {
    status?: SupportTicket['status'];
    category?: TicketCategory;
    page: number;
    limit: number;
    skip: number;
  }) {
    return this.tickets.adminList(q);
  }

  async adminDetail(id: string) {
    const t = await this.tickets.get(id);
    const job = await this.job(t.subjectType === 'order' ? 'FOOD' : 'PARCEL', t.subjectId);
    if (!job) throw new NotFoundException();
    const [assets, refunded, names] = await Promise.all([
      this.prisma.uploadedAsset.findMany({ where: { id: { in: t.photos.map((p) => p.assetId) } } }),
      this.tickets.refundedFor(t.subjectType as 'order' | 'parcel', t.subjectId),
      this.names([t.reporterId, job.customerId, job.courierId]),
    ]);
    const cap = this.capFor(t, job, refunded);
    return {
      ...this.toReporterView(t),
      priority: t.priority,
      slaDueAt: t.slaDueAt,
      internalNote: t.internalNote,
      reporter: t.reporterId
        ? { id: t.reporterId, role: t.reporterRole, name: names.get(t.reporterId) ?? '' }
        : null,
      photos: assets.map((a) => this.uploads.privateUrl(a)),
      job: {
        type: job.kind,
        id: job.id,
        code: job.code,
        status: job.status,
        total: job.total,
        customer: { id: job.customerId, name: names.get(job.customerId) ?? '' },
        shopName: job.shopName,
        courier: job.courierId ? { id: job.courierId, name: names.get(job.courierId) ?? '' } : null,
        items: job.items.map((i) => ({ ...i, reported: t.itemIds.includes(i.id) })),
      },
      refund: {
        maxRefund: cap,
        alreadyRefunded: refunded,
        suggestedFunder: this.suggestedFunder(t, job),
      },
      allowedActions: t.status === 'RESOLVED' ? [] : this.allowedActions(job, cap),
    };
  }

  async resolve(adminId: string, ticketId: string, dto: ResolveInput): Promise<SupportTicket> {
    const t = await this.tickets.get(ticketId);
    if (t.status === 'RESOLVED') throw this.ticketInvalid('Tiket sudah diselesaikan.');
    const kind: JobKind = t.subjectType === 'order' ? 'FOOD' : 'PARCEL';
    const job = await this.job(kind, t.subjectId);
    if (!job) throw new NotFoundException();
    const cap = this.capFor(
      t,
      job,
      await this.tickets.refundedFor(t.subjectType as 'order' | 'parcel', job.id),
    );
    if (!this.allowedActions(job, cap).includes(dto.action)) {
      throw this.ticketInvalid('Aksi ini tidak sesuai status pesanan.');
    }

    let funder: Funder | null = null;
    if (dto.action === 'REFUND') {
      if (!dto.amount || dto.amount < 1) throw this.invalid('amount', 'Isi nominal refund.');
      if (dto.amount > cap) {
        throw new AppException(
          ErrorCode.REFUND_EXCEEDS_LIMIT,
          `Refund maksimal ${rupiah(cap)}.`,
          HttpStatus.BAD_REQUEST,
          { maxRefund: cap },
        );
      }
      funder = dto.fundedBy ?? this.suggestedFunder(t, job);
      if (funder === 'MERCHANT' && !job.merchantId)
        throw this.invalid('fundedBy', 'Kiriman barang tidak punya warung.');
      if (funder === 'COURIER' && !job.courierId)
        throw this.invalid('fundedBy', 'Pesanan ini tidak punya kurir.');
    }

    // Klaim tiket dulu (cegah keputusan ganda), kembalikan bila aksinya gagal.
    const claimed = await this.prisma.supportTicket.updateMany({
      where: { id: ticketId, status: { not: 'RESOLVED' } },
      data: {
        status: 'RESOLVED',
        resolution: dto.action,
        resolvedAt: new Date(),
        resolvedById: adminId,
        internalNote: dto.internalNote ?? null,
        resolutionNote: dto.message ?? null,
      },
    });
    if (claimed.count !== 1) throw this.ticketInvalid('Tiket sudah diselesaikan.');

    let shares: { partner: number; platform: number } | null = null;
    try {
      if (dto.action === 'REFUND')
        shares = await this.refund(adminId, t, job, dto.amount!, funder!);
      else if (dto.action === 'COMPLETE_JOB') {
        const note = `Diselesaikan admin dari ${t.code}`;
        if (kind === 'FOOD') await this.orders.adminComplete(adminId, job.id, note);
        else await this.parcels.adminComplete(adminId, job.id, note);
      } else if (dto.action === 'CANCEL_JOB') {
        const note = dto.message ?? `Dibatalkan admin dari ${t.code}`;
        if (kind === 'FOOD') await this.orders.adminCancel(adminId, job.id, note);
        else await this.parcels.adminCancel(adminId, job.id, note);
      }
    } catch (err) {
      await this.prisma.supportTicket.update({
        where: { id: ticketId },
        data: {
          status: t.status,
          resolution: null,
          resolvedAt: null,
          resolvedById: null,
          internalNote: t.internalNote,
          resolutionNote: t.resolutionNote,
        },
      });
      throw err;
    }

    await this.audit.record({
      actorId: adminId,
      action: 'ticket.resolve',
      entityType: 'ticket',
      entityId: ticketId,
      before: { status: t.status },
      after: {
        resolution: dto.action,
        refundAmount: dto.amount ?? null,
        fundedBy: funder,
        platformCovered: shares?.platform ?? null,
        job: job.code,
      },
    });
    await this.notifyResolution(t, job, dto, funder, shares);
    return this.tickets.get(ticketId);
  }

  // ───────────── Internal ─────────────

  private async refund(
    adminId: string,
    t: SupportTicket,
    job: JobView,
    amount: number,
    funder: Funder,
  ): Promise<{ partner: number; platform: number }> {
    const partnerId =
      funder === 'MERCHANT' ? job.merchantId : funder === 'COURIER' ? job.courierId : null;
    return this.prisma.$transaction(async (tx) => {
      const available = partnerId ? (await this.ledger.balances(partnerId, tx)).available : 0;
      const shares = refundShares(amount, funder, available);
      await this.ledger.post(
        {
          type: 'TICKET_REFUND',
          idempotencyKey: `ticket:refund:${t.id}`,
          description: `Refund laporan ${t.code} (${job.code})`,
          reference: { type: 'ticket', id: t.id, code: t.code },
          createdById: adminId,
          lines: [
            { account: { userId: job.customerId, type: 'USER_AVAILABLE' }, credit: amount },
            ...(shares.partner > 0 && partnerId
              ? [
                  {
                    account: { userId: partnerId, type: 'USER_AVAILABLE' as const },
                    debit: shares.partner,
                  },
                ]
              : []),
            ...(shares.platform > 0
              ? [{ account: { system: 'COMMISSION' as const }, debit: shares.platform }]
              : []),
          ],
        },
        tx,
      );
      await tx.supportTicket.update({
        where: { id: t.id },
        data: { refundAmount: amount, refundFundedBy: funder, platformCovered: shares.platform },
      });
      return shares;
    });
  }

  private async createTicket(
    reporterId: string,
    role: ReporterRole,
    job: JobView,
    category: TicketCategory,
    description: string,
    photoPublicIds: string[],
    extra: { itemIds?: string[]; requestedRefund?: number | null },
  ): Promise<SupportTicket> {
    const rule = CATEGORY_RULES[category];
    const verified = await Promise.all(
      photoPublicIds.map((pid) => this.uploads.verify(reporterId, 'REPORT_PHOTO', pid)),
    );
    try {
      const ticket = await this.prisma.$transaction(async (tx) => {
        const created = await this.tickets.create(tx, {
          category,
          priority: rule.priority,
          title: rule.label,
          description: description || rule.label,
          reporterId,
          reporterRole: role,
          subject: { type: job.kind === 'FOOD' ? 'order' : 'parcel', id: job.id, code: job.code },
          itemIds: extra.itemIds,
          requestedRefund: extra.requestedRefund,
        });
        for (const v of verified) {
          const asset = await this.uploads.markAttached(v.asset, v.resource, tx);
          await tx.ticketPhoto.create({ data: { ticketId: created.id, assetId: asset.id } });
        }
        return created;
      });
      await this.notifications.notify(reporterId, {
        category: 'SYSTEM',
        type: 'report.submitted',
        title: 'Laporan terkirim',
        body: `${ticket.code} untuk ${job.code} sedang ditinjau admin (maks. 1×24 jam).`,
        data: { ticketId: ticket.id, code: ticket.code },
      });
      return ticket;
    } catch (err) {
      if (isPrismaKnownError(err) && err.code === 'P2002') throw this.notAllowed('OPEN_EXISTS');
      throw err;
    }
  }

  private async notifyResolution(
    t: SupportTicket,
    job: JobView,
    dto: ResolveInput,
    funder: Funder | null,
    shares: { partner: number; platform: number } | null,
  ): Promise<void> {
    if (t.reporterId) {
      const body =
        dto.action === 'REFUND'
          ? `${t.code}: refund ${rupiah(dto.amount!)} sudah masuk ke saldo.`
          : dto.action === 'CANCEL_JOB'
            ? `${t.code}: pesanan ${job.code} dibatalkan, dana dikembalikan.`
            : dto.action === 'COMPLETE_JOB'
              ? `${t.code}: pesanan ${job.code} diselesaikan admin.`
              : `${t.code}: ${dto.message ?? 'laporan sudah ditinjau admin.'}`;
      const title =
        dto.action === 'NO_ACTION' ? 'Laporan kendala ditinjau' : 'Laporan kendala disetujui';
      await this.notifications.notify(
        t.reporterId,
        {
          category: 'SYSTEM',
          type: 'report.resolved',
          title,
          body,
          data: { ticketId: t.id, code: t.code },
        },
        t.reporterRole === 'CUSTOMER'
          ? {
              template: 'ticket.resolved',
              vars: { code: t.code, title, message: dto.message ?? body },
            }
          : undefined,
      );
    }
    const partnerId =
      funder === 'MERCHANT' ? job.merchantId : funder === 'COURIER' ? job.courierId : null;
    if (partnerId && shares && shares.partner > 0) {
      await this.notifications.notify(partnerId, {
        category: 'WALLET',
        type: 'wallet.refund_charged',
        title: 'Saldo dipotong untuk refund',
        body: `${rupiah(shares.partner)} untuk refund ${job.code} (${t.code}).`,
        data: { ticketId: t.id, code: t.code },
      });
    }
  }

  private async job(kind: JobKind, id: string): Promise<JobView | null> {
    if (kind === 'FOOD') {
      const o = await this.ordersQuery.getById(id).catch(() => null);
      if (!o) return null;
      return {
        kind,
        id: o.id,
        code: o.code,
        status: o.status,
        total: o.total,
        deliveredAt: o.deliveredAt,
        customerId: o.customerId,
        merchantId: (await this.shops.pickupInfo(o.shopId)).ownerId,
        courierId: o.courierId,
        shopName: o.shopName,
        active: (ACTIVE_STATUSES as readonly string[]).includes(o.status),
        items: o.items.map((i) => ({
          id: i.id,
          name: i.name,
          qty: i.qty,
          lineTotal: i.lineTotal,
          removed: i.removedAt !== null,
        })),
      };
    }
    const p = (await this.parcelsQuery.byIds([id]))[0];
    if (!p) return null;
    return {
      kind,
      id: p.id,
      code: p.code,
      status: p.status,
      total: p.total,
      deliveredAt: p.deliveredAt,
      customerId: p.senderId,
      merchantId: null,
      courierId: p.courierId,
      shopName: null,
      active: (PARCEL_ACTIVE as readonly string[]).includes(p.status),
      items: [],
    };
  }

  private capFor(t: SupportTicket, job: JobView, alreadyRefunded: number): number {
    const reported = job.items.filter((i) => t.itemIds.includes(i.id));
    return refundCap({
      jobTotal: job.total,
      itemsValue: reported.length ? reported.reduce((s, i) => s + i.lineTotal, 0) : null,
      alreadyRefunded,
    });
  }

  private allowedActions(job: JobView, cap: number): TicketResolution[] {
    const actions: TicketResolution[] = [];
    if (job.status === 'DELIVERED' && cap > 0) actions.push('REFUND');
    if (
      (job.kind === 'FOOD' && job.status === 'PICKED_UP') ||
      (job.kind === 'PARCEL' && job.status === 'IN_TRANSIT')
    ) {
      actions.push('COMPLETE_JOB');
    }
    if (job.active) actions.push('CANCEL_JOB');
    actions.push('NO_ACTION');
    return actions;
  }

  private suggestedFunder(t: SupportTicket, job: JobView): Funder {
    const f = CATEGORY_RULES[t.category].funder[job.kind] ?? 'PLATFORM';
    if (f === 'MERCHANT' && !job.merchantId) return 'PLATFORM';
    if (f === 'COURIER' && !job.courierId) return 'PLATFORM';
    return f;
  }

  private toReporterView(t: SupportTicket) {
    return {
      id: t.id,
      code: t.code,
      category: t.category,
      title: t.title,
      description: t.description,
      status: t.status,
      subject: {
        type: t.subjectType === 'order' ? 'FOOD' : 'PARCEL',
        id: t.subjectId,
        code: t.subjectCode,
      },
      itemIds: t.itemIds,
      requestedRefund: t.requestedRefund,
      resolution: t.resolution,
      refundAmount: t.refundAmount,
      resolutionNote: t.resolutionNote,
      resolvedAt: t.resolvedAt,
      createdAt: t.createdAt,
    };
  }

  private async names(ids: (string | null)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const users = await Promise.all(unique.map((id) => this.users.findById(id)));
    return new Map(unique.map((id, i) => [id, shortName(users[i]?.name ?? '')]));
  }

  private rule(category: TicketCategory, role: ReporterRole, kind: JobKind) {
    const rule = CATEGORY_RULES[category];
    if (rule.role !== role || !rule.jobs.includes(kind)) {
      throw this.invalid('category', 'Jenis kendala tidak tersedia untuk pesanan ini.');
    }
    return rule;
  }

  private notAllowed(reason: string): AppException {
    const message: Record<string, string> = {
      NOT_DELIVERED: 'Laporan hanya untuk pesanan yang sudah selesai.',
      WINDOW_CLOSED: 'Batas melapor 7 hari setelah pesanan selesai sudah lewat.',
      NOT_ACTIVE: 'Pesanan ini sudah tidak berjalan.',
      OPEN_EXISTS: 'Masih ada laporanmu yang sedang ditinjau untuk pesanan ini.',
    };
    return new AppException(
      ErrorCode.REPORT_NOT_ALLOWED,
      message[reason] ?? 'Laporan tidak bisa dikirim.',
      HttpStatus.CONFLICT,
      {
        reason,
      },
    );
  }

  private ticketInvalid(message: string): AppException {
    return new AppException(ErrorCode.TICKET_INVALID_STATE, message, HttpStatus.CONFLICT);
  }

  private invalid(field: string, message: string): AppException {
    return new AppException(
      ErrorCode.VALIDATION_ERROR,
      'Data yang dikirim tidak valid.',
      HttpStatus.BAD_REQUEST,
      [{ field, messages: [message] }],
    );
  }
}
