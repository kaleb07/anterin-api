import { Injectable, NotFoundException } from '@nestjs/common';
import { type Paginated, paginate } from '@/common/dto/pagination.dto';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Prisma, SupportTicket } from '@/infrastructure/prisma/generated/client';
import type { TicketCategory, TicketPriority } from '@/infrastructure/prisma/generated/enums';
import { type AdminTicketFilter, adminTicketWhere } from './ticket-filters';

type Tx = Prisma.TransactionClient;

/** Maks pengguna yang namanya cocok dengan kata kunci pencarian tiket. */
const REPORTER_MATCH_LIMIT = 500;

/** SLA penanganan per prioritas (A05: "9 mnt lagi"). */
export const TICKET_SLA_MINUTES: Record<TicketPriority, number> = {
  HIGH: 30,
  NORMAL: 4 * 60,
  LOW: 24 * 60,
};

export interface TicketInput {
  category: TicketCategory;
  priority: TicketPriority;
  title: string;
  description: string;
  subject: { type: 'order' | 'parcel'; id: string; code: string };
  reporterId?: string | null;
  reporterRole?: 'CUSTOMER' | 'MERCHANT' | 'COURIER' | 'SYSTEM';
  itemIds?: string[];
  requestedRefund?: number | null;
}

/** @deprecated nama lama — dipakai Fase 7 (PIN terkunci). */
export type SystemTicketInput = TicketInput;

/**
 * Tiket kendala (A05): dibuat sistem (mis. PIN terkunci) atau dari laporan pelanggan/warung/kurir
 * (modul reports). Keputusan admin & refund ada di ReportsService.
 */
@Injectable()
export class TicketsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Dipanggil di dalam transaksi pemanggil agar tiket & efek sampingnya atomik. */
  async create(tx: Tx, input: TicketInput, now: Date = new Date()): Promise<SupportTicket> {
    const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('ticket_code_seq') AS n`;
    return tx.supportTicket.create({
      data: {
        code: `KND-${rows[0].n}`,
        category: input.category,
        priority: input.priority,
        title: input.title,
        description: input.description,
        reporterId: input.reporterId ?? null,
        reporterRole: input.reporterRole ?? 'SYSTEM',
        itemIds: input.itemIds ?? [],
        requestedRefund: input.requestedRefund ?? null,
        subjectType: input.subject.type,
        subjectId: input.subject.id,
        subjectCode: input.subject.code,
        slaDueAt: new Date(now.getTime() + TICKET_SLA_MINUTES[input.priority] * 60_000),
        createdAt: now,
      },
    });
  }

  createSystemTicket(tx: Tx, input: TicketInput, now: Date = new Date()): Promise<SupportTicket> {
    return this.create(tx, { ...input, reporterRole: 'SYSTEM', reporterId: null }, now);
  }

  async adminList(
    q: AdminTicketFilter & { page: number; limit: number; skip: number },
    now: Date = new Date(),
  ): Promise<Paginated<SupportTicket>> {
    const term = q.q?.trim();
    // Nama pelapor: tiket tidak berelasi ke pengguna → cari id pengguna yang namanya cocok dulu.
    const reporterIds = term
      ? (
          await this.prisma.user.findMany({
            where: { name: { contains: term, mode: 'insensitive' } },
            select: { id: true },
            take: REPORTER_MATCH_LIMIT,
          })
        ).map((u) => u.id)
      : [];
    const where = adminTicketWhere(q, now, reporterIds);
    const [rows, total] = await Promise.all([
      this.prisma.supportTicket.findMany({
        where,
        // Prioritas tinggi & SLA terdekat dulu.
        orderBy: [{ priority: 'desc' }, { slaDueAt: 'asc' }],
        skip: q.skip,
        take: q.limit,
      }),
      this.prisma.supportTicket.count({ where }),
    ]);
    return paginate(rows, total, q);
  }

  async get(id: string): Promise<SupportTicket & { photos: { assetId: string }[] }> {
    const t = await this.prisma.supportTicket.findUnique({
      where: { id },
      include: { photos: true },
    });
    if (!t) throw new NotFoundException();
    return t;
  }

  /** Laporan milik pelapor (06f, status laporan). */
  async listByReporter(reporterId: string, q: { page: number; limit: number; skip: number }) {
    const where = { reporterId };
    const [rows, total] = await Promise.all([
      this.prisma.supportTicket.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: q.skip,
        take: q.limit,
      }),
      this.prisma.supportTicket.count({ where }),
    ]);
    return paginate(rows, total, q);
  }

  forSubject(type: 'order' | 'parcel', id: string): Promise<SupportTicket[]> {
    return this.prisma.supportTicket.findMany({
      where: { subjectType: type, subjectId: id },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Total refund yang sudah diberikan untuk sebuah pesanan (batas refund berikutnya). */
  async refundedFor(type: 'order' | 'parcel', id: string): Promise<number> {
    const r = await this.prisma.supportTicket.aggregate({
      where: { subjectType: type, subjectId: id, resolution: 'REFUND', status: 'RESOLVED' },
      _sum: { refundAmount: true },
    });
    return r._sum.refundAmount ?? 0;
  }
}
