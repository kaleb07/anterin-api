import { UploadPurpose, UserRole } from '@/infrastructure/prisma/generated/enums';
import type { DeliveryType } from '@/infrastructure/cloudinary/cloudinary.client';

const IMAGES = ['jpg', 'jpeg', 'png', 'webp'];
const IMAGES_AND_PDF = [...IMAGES, 'pdf'];

export interface PurposeRule {
  /** Role yang boleh meminta signature. */
  roles: readonly UserRole[];
  /** `authenticated` = hanya via signed URL berumur pendek setelah cek otorisasi. */
  delivery: DeliveryType;
  formats: readonly string[];
}

/** task.md 0c — tabel purpose → folder & tipe pengiriman. */
export const PURPOSE_RULES: Record<UploadPurpose, PurposeRule> = {
  MENU_PHOTO: { roles: [UserRole.MERCHANT], delivery: 'upload', formats: IMAGES },
  SHOP_BANNER: { roles: [UserRole.MERCHANT], delivery: 'upload', formats: IMAGES },
  AVATAR: {
    roles: [UserRole.CUSTOMER, UserRole.MERCHANT, UserRole.COURIER],
    delivery: 'upload',
    formats: IMAGES,
  },
  /** Top up hanya untuk pelanggan (11b). */
  TOPUP_PROOF: {
    roles: [UserRole.CUSTOMER],
    delivery: 'authenticated',
    formats: IMAGES_AND_PDF,
  },
  PARTNER_DOCUMENT: {
    roles: [UserRole.MERCHANT, UserRole.COURIER],
    delivery: 'authenticated',
    formats: IMAGES_AND_PDF,
  },
  REPORT_PHOTO: {
    roles: [UserRole.CUSTOMER, UserRole.MERCHANT, UserRole.COURIER],
    delivery: 'authenticated',
    formats: IMAGES,
  },
  /** Foto bukti jemput kurir (kirim barang & makanan). */
  PICKUP_PROOF: { roles: [UserRole.COURIER], delivery: 'authenticated', formats: IMAGES },
  /** Foto bukti serah terima kurir (opsional, makanan & kirim barang). */
  DELIVERY_PROOF: { roles: [UserRole.COURIER], delivery: 'authenticated', formats: IMAGES },
  /** Bukti transfer penarikan dari admin (A04), dikirim ke mitra. */
  TRANSFER_PROOF: { roles: [UserRole.ADMIN], delivery: 'authenticated', formats: IMAGES_AND_PDF },
  /**
   * Gambar kategori menu & kategori warung (admin), tampil publik di aplikasi. SVG diizinkan (ikon),
   * tetapi selalu DIKIRIM sebagai PNG (lihat `publicImageUrl` rasterize) – SVG mentah tidak
   * pernah disajikan ke aplikasi.
   */
  CATEGORY_IMAGE: { roles: [UserRole.ADMIN], delivery: 'upload', formats: [...IMAGES, 'svg'] },
};

/** `antarin/dev/private/partner_document/<ownerId>` */
export function purposeFolder(rootFolder: string, purpose: UploadPurpose, ownerId: string): string {
  const access = PURPOSE_RULES[purpose].delivery === 'upload' ? 'public' : 'private';
  return `${rootFolder}/${access}/${purpose.toLowerCase()}/${ownerId}`;
}
