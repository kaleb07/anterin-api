import { phoneQuery } from '@/common/utils/search';
import type { Prisma } from '@/infrastructure/prisma/generated/client';
import type { ApplicationStatus, PartnerType } from '@/infrastructure/prisma/generated/enums';

export interface AdminApplicationFilter {
  status: ApplicationStatus;
  type?: PartnerType;
  /** Nama warung, nama/email/telepon pemilik. */
  q?: string;
}

/** Filter antrean verifikasi mitra (A02) — kueri Prisma terparameter, tanpa SQL mentah. */
export function adminApplicationWhere(
  f: AdminApplicationFilter,
): Prisma.PartnerApplicationWhereInput {
  const q = f.q?.trim();
  const phone = q ? phoneQuery(q) : null;
  return {
    status: f.status,
    ...(f.type && { type: f.type }),
    ...(q && {
      OR: [
        { user: { name: { contains: q, mode: 'insensitive' } } },
        { user: { email: { contains: q, mode: 'insensitive' } } },
        { user: { phone: { contains: q } } },
        ...(phone && phone !== q ? [{ user: { phone: { contains: phone } } }] : []),
        { user: { shop: { is: { name: { contains: q, mode: 'insensitive' } } } } },
      ],
    }),
  };
}
