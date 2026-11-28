import { Injectable, NotFoundException } from '@nestjs/common';
import { type Paginated, paginate } from '@/common/dto/pagination.dto';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Prisma, SupportTicket } from '@/infrastructure/prisma/generated/client';
import type {
  TicketCategory,
  TicketPriority,
  TicketStatus,
} from '@/infrastructure/prisma/generated/enums';

type Tx = Prisma.TransactionClient;

/** SLA penanganan per prioritas (A05: "9 mnt lagi"). */
export const TICKET_SLA_MINUTES: Record<TicketPriority, number> = {
  HIGH: 30,
  NORMAL: 4 * 60,
  LOW: 24 * 60,
};

export interface SystemTicketInput {
  category: TicketCategory;
  priority: TicketPriority;
  title: string;
  description: string;
  subject: { type: 'order' | 'parcel'; id: string; code: string };
}

/**
 * Tiket kendala — versi minimal (Fase 7): dibuat otomatis oleh sistem (mis. PIN terkunci),
 * dibaca admin. Laporan pelanggan/mitra, foto, dan keputusan refund menyusul di Fase 9.
 */
@Injectable()
export class TicketsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Dipanggil di dalam transaksi pemanggil agar tiket & perubahan statusnya atomik. */
  async createSystemTicket(
    tx: Tx,
    input: SystemTicketInput,
    now: Date = new Date(),
  ): Promise<SupportTicket> {
    const rows = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('ticket_code_seq') AS n`;
    return tx.supportTicket.create({
      data: {
        code: `KND-${rows[0].n}`,
        category: input.category,
        priority: input.priority,
        title: input.title,
        description: input.description,
        subjectType: input.subject.type,
        subjectId: input.subject.id,
        subjectCode: input.subject.code,
        slaDueAt: new Date(now.getTime() + TICKET_SLA_MINUTES[input.priority] * 60_000),
        createdAt: now,
      },
    });
  }

  async adminList(q: {
    status?: TicketStatus;
    page: number;
    limit: number;
    skip: number;
  }): Promise<Paginated<SupportTicket>> {
    const where: Prisma.SupportTicketWhereInput = q.status ? { status: q.status } : {};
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

  async adminGet(id: string): Promise<SupportTicket> {
    const t = await this.prisma.supportTicket.findUnique({ where: { id } });
    if (!t) throw new NotFoundException();
    return t;
  }

  forSubject(type: 'order' | 'parcel', id: string): Promise<SupportTicket[]> {
    return this.prisma.supportTicket.findMany({
      where: { subjectType: type, subjectId: id },
      orderBy: { createdAt: 'desc' },
    });
  }
}
