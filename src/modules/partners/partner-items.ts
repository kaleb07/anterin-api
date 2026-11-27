import { ApplicationItemKind, PartnerType } from '@/infrastructure/prisma/generated/enums';

/** Item yang berupa berkas (diunggah ke Cloudinary sebagai PARTNER_DOCUMENT → authenticated). */
export const DOCUMENT_KINDS: ReadonlySet<ApplicationItemKind> = new Set([
  ApplicationItemKind.KTP,
  ApplicationItemKind.SHOP_PHOTO,
  ApplicationItemKind.MENU_PHOTO,
  ApplicationItemKind.NIB,
  ApplicationItemKind.SIM_C,
  ApplicationItemKind.STNK,
  ApplicationItemKind.SELFIE_KTP,
]);

interface KindRule {
  required: readonly ApplicationItemKind[];
  optional: readonly ApplicationItemKind[];
}

/** Daftar dokumen & data per jenis mitra — sesuai layar 09/10 (dokumen opsional: menu, NIB). */
export const PARTNER_KINDS: Record<PartnerType, KindRule> = {
  MERCHANT: {
    required: [
      ApplicationItemKind.SHOP_DATA,
      ApplicationItemKind.SHOP_LOCATION,
      ApplicationItemKind.KTP,
      ApplicationItemKind.SHOP_PHOTO,
      ApplicationItemKind.BANK_ACCOUNT,
    ],
    optional: [ApplicationItemKind.MENU_PHOTO, ApplicationItemKind.NIB],
  },
  COURIER: {
    required: [
      ApplicationItemKind.VEHICLE_DATA,
      ApplicationItemKind.KTP,
      ApplicationItemKind.SIM_C,
      ApplicationItemKind.STNK,
      ApplicationItemKind.SELFIE_KTP,
      ApplicationItemKind.BANK_ACCOUNT,
    ],
    optional: [],
  },
};

export function allowedKinds(type: PartnerType): ApplicationItemKind[] {
  return [...PARTNER_KINDS[type].required, ...PARTNER_KINDS[type].optional];
}

export const ITEM_LABELS: Record<ApplicationItemKind, string> = {
  KTP: 'Foto KTP',
  SHOP_PHOTO: 'Foto tampak depan warung',
  MENU_PHOTO: 'Foto menu atau produk',
  NIB: 'NIB / izin usaha',
  SHOP_DATA: 'Data warung',
  SHOP_LOCATION: 'Titik lokasi di peta',
  SIM_C: 'Foto SIM C',
  STNK: 'Foto STNK',
  SELFIE_KTP: 'Selfie dengan KTP',
  VEHICLE_DATA: 'Data kendaraan',
  BANK_ACCOUNT: 'Rekening pencairan',
};
