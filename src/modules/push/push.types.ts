/** Nama job BullMQ untuk pengiriman push. */
export const PUSH_JOB = 'send';

/** Kategori preferensi notifikasi (sama dengan kolom NotificationPreference). */
export type PushCategory = 'orderOffers' | 'orderStatus' | 'wallet' | 'reports';

/**
 * Payload push yang dikirim ke FCM. `data` hanya string dan TIDAK boleh memuat data sensitif
 * (alamat lengkap, PIN, nominal rekening). `silent` = data-only tanpa notifikasi tampil
 * (mis. menutup kartu tawaran di perangkat kurir lain).
 */
export interface PushPayload {
  type: string;
  title: string;
  body: string;
  /** Deep link relatif FE PWA, mis. /pesanan/<id>. */
  url?: string;
  data?: Record<string, string>;
  /** Tawaran order: TTL pendek + urgency tinggi. */
  ttlSeconds?: number;
  urgent?: boolean;
  silent?: boolean;
}

export interface PushJobData {
  userIds: string[];
  payload: PushPayload;
}

export const MAX_DEVICES_PER_USER = 5;
/** Throttle: satu push tipe sama per rujukan dalam jendela ini (anti-spam). */
export const DEDUPE_TTL_SEC = 10;
/** TTL tawaran order di push (urgency tinggi) — selaras dengan timeout gelombang dispatch. */
export const OFFER_PUSH_TTL_SEC = 30;
/** TTL push kritis lain (mis. pesanan baru ke merchant) — tetap relevan beberapa menit. */
export const CRITICAL_PUSH_TTL_SEC = 300;
