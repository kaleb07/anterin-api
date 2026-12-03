import { UploadPurpose, UserRole } from '@/infrastructure/prisma/generated/enums';
import type { DeliveryType } from '@/infrastructure/cloudinary/cloudinary.client';

const IMAGES = ['jpg', 'jpeg', 'png', 'webp'];
const IMAGES_AND_PDF = [...IMAGES, 'pdf'];

export interface PurposeRule {
  /** Modul (folder src/modules) yang menyimpan aset ini → folder Cloudinary per modul. */
  module: string;
  /** Role yang boleh meminta signature. */
  roles: readonly UserRole[];
  /** `authenticated` = hanya via signed URL berumur pendek setelah cek otorisasi. */
  delivery: DeliveryType;
  formats: readonly string[];
}

/**
 * task.md 0c — tabel purpose → modul, tipe pengiriman & format. Bukti jemput/serah terima dipakai
 * pesanan & kiriman barang (purpose diminta sebelum tahu jenis pekerjaannya) → modul courier-jobs.
 */
export const PURPOSE_RULES: Record<UploadPurpose, PurposeRule> = {
  MENU_PHOTO: { module: 'shops', roles: [UserRole.MERCHANT], delivery: 'upload', formats: IMAGES },
  SHOP_BANNER: { module: 'shops', roles: [UserRole.MERCHANT], delivery: 'upload', formats: IMAGES },
  /** Foto profil – semua peran, termasuk admin (halaman profil admin). */
  AVATAR: {
    module: 'users',
    roles: [UserRole.CUSTOMER, UserRole.MERCHANT, UserRole.COURIER, UserRole.ADMIN],
    delivery: 'upload',
    formats: IMAGES,
  },
  /** Top up hanya untuk pelanggan (11b). */
  TOPUP_PROOF: {
    module: 'topups',
    roles: [UserRole.CUSTOMER],
    delivery: 'authenticated',
    formats: IMAGES_AND_PDF,
  },
  PARTNER_DOCUMENT: {
    module: 'partners',
    roles: [UserRole.MERCHANT, UserRole.COURIER],
    delivery: 'authenticated',
    formats: IMAGES_AND_PDF,
  },
  REPORT_PHOTO: {
    module: 'reports',
    roles: [UserRole.CUSTOMER, UserRole.MERCHANT, UserRole.COURIER],
    delivery: 'authenticated',
    formats: IMAGES,
  },
  /** Foto bukti jemput kurir (kirim barang & makanan). */
  PICKUP_PROOF: {
    module: 'courier-jobs',
    roles: [UserRole.COURIER],
    delivery: 'authenticated',
    formats: IMAGES,
  },
  /** Foto bukti serah terima kurir (opsional, makanan & kirim barang). */
  DELIVERY_PROOF: {
    module: 'courier-jobs',
    roles: [UserRole.COURIER],
    delivery: 'authenticated',
    formats: IMAGES,
  },
  /** Bukti transfer penarikan dari admin (A04), dikirim ke mitra. */
  TRANSFER_PROOF: {
    module: 'withdrawals',
    roles: [UserRole.ADMIN],
    delivery: 'authenticated',
    formats: IMAGES_AND_PDF,
  },
  /**
   * Gambar kategori menu & kategori warung (admin), tampil publik di aplikasi. SVG diizinkan (ikon),
   * tetapi selalu DIKIRIM sebagai PNG (lihat `publicImageUrl` rasterize) – SVG mentah tidak
   * pernah disajikan ke aplikasi.
   */
  CATEGORY_IMAGE: {
    module: 'shops',
    roles: [UserRole.ADMIN],
    delivery: 'upload',
    formats: [...IMAGES, 'svg'],
  },
};

/**
 * Folder aset di Media Library Cloudinary: `antarin/<env>/<modul>/<purpose>`, mis.
 * `antarin/prod/shops/menu_photo`. Akun memakai dynamic folder mode: folder ditentukan parameter
 * `asset_folder` (bukan path public_id), jadi nilai ini WAJIB ikut ditandatangani saat upload.
 */
export function purposeFolder(rootFolder: string, purpose: UploadPurpose): string {
  return `${rootFolder}/${PURPOSE_RULES[purpose].module}/${purpose.toLowerCase()}`;
}

/** public_id = `<folder>/<ownerId>/<token>` — pemilik tetap terbaca dari id saat menelusuri aset. */
export function purposePublicId(
  rootFolder: string,
  purpose: UploadPurpose,
  ownerId: string,
  token: string,
): string {
  return `${purposeFolder(rootFolder, purpose)}/${ownerId}/${token}`;
}
