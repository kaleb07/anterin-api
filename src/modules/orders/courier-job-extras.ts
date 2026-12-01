import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { UploadedAsset } from '@/infrastructure/prisma/generated/client';
import type { UploadsService } from '@/modules/uploads/uploads.service';
import type { CourierJobReviewResponse, CourierProofResponse } from './dto/order.dto';
import { shortName } from './order-presenter';

/**
 * Bagian detail pekerjaan kurir yang sama untuk makanan & kirim barang (K02/K04/K13): ulasan
 * pelanggan untuk kurir pada pekerjaan itu dan foto bukti (URL privat bertanda tangan).
 */

/** Ulasan per pekerjaan (satu kueri rating + satu kueri nama). Pelanggan ditampilkan "Sinta R.". */
export async function courierReviews(
  prisma: PrismaService,
  jobType: 'FOOD' | 'PARCEL',
  jobIds: string[],
): Promise<Map<string, CourierJobReviewResponse>> {
  if (!jobIds.length) return new Map();
  const ratings = await prisma.courierRating.findMany({
    where: { jobType, jobId: { in: jobIds } },
  });
  if (!ratings.length) return new Map();
  const users = await prisma.user.findMany({
    where: { id: { in: [...new Set(ratings.map((r) => r.customerId))] } },
    select: { id: true, name: true },
  });
  const nameOf = new Map(users.map((u) => [u.id, u.name]));
  return new Map(
    ratings.map((r) => [
      r.jobId,
      {
        rating: r.rating,
        // Rating kurir (06b) belum punya komentar; komentar ulasan warung bukan untuk kurir.
        comment: null,
        tags: r.tags,
        customerName: shortName(nameOf.get(r.customerId) ?? 'Pengguna'),
      },
    ]),
  );
}

/** Foto bukti yang ada saja, berurutan jemput → serah terima. URL privat ±10 menit. */
export function courierProofs(
  uploads: UploadsService,
  proofs: {
    kind: 'PICKUP' | 'DELIVERY';
    asset: UploadedAsset | null | undefined;
    at: Date | null;
  }[],
): CourierProofResponse[] {
  return proofs.flatMap(({ kind, asset, at }) => {
    const url = uploads.privateUrl(asset);
    return url ? [{ kind, url, at }] : [];
  });
}
