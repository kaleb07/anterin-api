import { wibCreatedRange } from '@/common/utils/search';
import type { Prisma } from '@/infrastructure/prisma/generated/client';
import type { WithdrawalStatus } from '@/infrastructure/prisma/generated/enums';

export type WithdrawalRole = 'CUSTOMER' | 'MERCHANT' | 'COURIER';

export interface AdminWithdrawalFilter {
  status: WithdrawalStatus;
  /** Kode WD-, nama pengguna, atau nama pemilik rekening. */
  q?: string;
  role?: WithdrawalRole;
  /** Tanggal WIB YYYY-MM-DD (inklusif) atas createdAt. */
  from?: string;
  to?: string;
  /** Hanya yang lewat batas (REQUESTED & dueAt < now). */
  overdue?: boolean;
}

/** Filter antrean penarikan admin (A04) — kueri Prisma terparameter, tanpa SQL mentah. */
export function adminWithdrawalWhere(
  f: AdminWithdrawalFilter,
  now: Date = new Date(),
): Prisma.WithdrawalWhereInput {
  const createdAt = wibCreatedRange(f.from, f.to);
  const q = f.q?.trim();
  return {
    status: f.overdue ? 'REQUESTED' : f.status,
    ...(f.overdue && { dueAt: { lt: now } }),
    ...(f.role && { user: { role: f.role } }),
    ...(createdAt && { createdAt }),
    ...(q && {
      OR: [
        { code: { contains: q, mode: 'insensitive' } },
        { user: { name: { contains: q, mode: 'insensitive' } } },
        { holderName: { contains: q, mode: 'insensitive' } },
      ],
    }),
  };
}

/** "Lewat batas": masih REQUESTED dan batas 1×24 jam sudah lewat. */
export function isWithdrawalOverdue(
  w: { status: WithdrawalStatus; dueAt: Date },
  now: Date = new Date(),
): boolean {
  return w.status === 'REQUESTED' && w.dueAt.getTime() < now.getTime();
}
