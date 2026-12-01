import { rupiahQuery, wibCreatedRange } from '@/common/utils/search';
import type { Prisma } from '@/infrastructure/prisma/generated/client';
import type { TopupStatus } from '@/infrastructure/prisma/generated/enums';

export interface AdminTopupFilter {
  status: TopupStatus;
  /** Kode TU-, nama/email pengguna, atau nominal persis (totalAmount) bila angka. */
  q?: string;
  /** Tanggal WIB YYYY-MM-DD (inklusif) atas createdAt. */
  from?: string;
  to?: string;
}

/** Filter antrean top up admin (A03) — kueri Prisma terparameter, tanpa SQL mentah. */
export function adminTopupWhere(f: AdminTopupFilter): Prisma.TopupRequestWhereInput {
  const createdAt = wibCreatedRange(f.from, f.to);
  const q = f.q?.trim();
  const amount = q ? rupiahQuery(q) : null;
  return {
    status: f.status,
    ...(createdAt && { createdAt }),
    ...(q && {
      OR: [
        { code: { contains: q, mode: 'insensitive' } },
        { user: { name: { contains: q, mode: 'insensitive' } } },
        { user: { email: { contains: q, mode: 'insensitive' } } },
        ...(amount !== null ? [{ totalAmount: amount }] : []),
      ],
    }),
  };
}
