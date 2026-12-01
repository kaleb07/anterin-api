import type { Prisma } from '@/infrastructure/prisma/generated/client';
import type {
  TicketCategory,
  TicketPriority,
  TicketStatus,
} from '@/infrastructure/prisma/generated/enums';

export type TicketReporterRole = 'CUSTOMER' | 'MERCHANT' | 'COURIER' | 'SYSTEM';

export interface AdminTicketFilter {
  status?: TicketStatus;
  category?: TicketCategory;
  priority?: TicketPriority;
  reporterRole?: TicketReporterRole;
  /** Kode tiket (KND-), kode pesanan/kiriman, atau nama pelapor. */
  q?: string;
  /** true = hanya yang lewat SLA (belum selesai & slaDueAt < sekarang). */
  overdue?: boolean;
}

/**
 * Filter antrean tiket admin (A05) — kueri Prisma terparameter, tanpa SQL mentah.
 * `reporterIds` = pengguna yang namanya cocok dengan `q` (dicari terpisah; tiket tidak punya
 * relasi ke pengguna).
 */
export function adminTicketWhere(
  f: AdminTicketFilter,
  now: Date,
  reporterIds: readonly string[] = [],
): Prisma.SupportTicketWhereInput {
  const and: Prisma.SupportTicketWhereInput[] = [];
  if (f.status) and.push({ status: f.status });
  if (f.category) and.push({ category: f.category });
  if (f.priority) and.push({ priority: f.priority });
  if (f.reporterRole) and.push({ reporterRole: f.reporterRole });
  if (f.overdue) and.push({ status: { not: 'RESOLVED' }, slaDueAt: { lt: now } });
  const q = f.q?.trim();
  if (q) {
    and.push({
      OR: [
        { code: { contains: q, mode: 'insensitive' } },
        { subjectCode: { contains: q, mode: 'insensitive' } },
        ...(reporterIds.length ? [{ reporterId: { in: [...reporterIds] } }] : []),
      ],
    });
  }
  return and.length ? { AND: and } : {};
}
