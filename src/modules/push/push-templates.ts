import type { PushCategory } from './push.types';

export interface PushRule {
  category: PushCategory;
  /** Dikirim walau kategori dimatikan / di luar jam sunyi (tawaran order & pesanan baru). */
  critical?: boolean;
}

/** Type notifikasi untuk tawaran order rebutan (kurir) & penutupan kartu tawaran. */
export const OFFER_NEW = 'offer.new';
export const OFFER_CLOSED = 'offer.closed';

/**
 * Peta terpusat event → aturan push (Fase 9b). Judul & isi push memakai teks notifikasi in-app
 * (sudah Bahasa Indonesia) agar tidak terduplikasi; peta ini menentukan kategori preferensi,
 * kekritisan, dan (lewat `deepLink`) tautan. Type yang tidak terdaftar TIDAK di-push — termasuk
 * notifikasi `admin.*` (antrean admin cukup in-app).
 */
export const PUSH_RULES: Record<string, PushRule> = {
  // Kurir – tawaran rebutan (kritis).
  [OFFER_NEW]: { category: 'orderOffers', critical: true },

  // Merchant – pesanan baru (kritis: harus segera diterima sebelum batal otomatis).
  'order.new': { category: 'orderStatus', critical: true },

  // Status pesanan makanan.
  'order.accepted': { category: 'orderStatus' },
  'order.cooking': { category: 'orderStatus' },
  'order.picked_up': { category: 'orderStatus' },
  'order.delivered': { category: 'orderStatus' },
  'order.rejected': { category: 'orderStatus' },
  'order.auto_cancelled': { category: 'orderStatus' },
  'order.cancelled_by_customer': { category: 'orderStatus' },
  'order.cancelled_by_admin': { category: 'orderStatus' },
  'order.courier_assigned': { category: 'orderStatus' },
  'order.courier_reassigning': { category: 'orderStatus' },
  'order.settled': { category: 'orderStatus' },
  'order.items_removed': { category: 'orderStatus' },
  'job.reassigned': { category: 'orderStatus' },

  // Status kiriman barang.
  'parcel.courier_assigned': { category: 'orderStatus' },
  'parcel.courier_reassigning': { category: 'orderStatus' },
  'parcel.picked_up': { category: 'orderStatus' },
  'parcel.delivered': { category: 'orderStatus' },
  'parcel.settled': { category: 'orderStatus' },
  'parcel.no_courier': { category: 'orderStatus' },
  'parcel.cancelled_by_sender': { category: 'orderStatus' },
  'parcel.cancelled_by_admin': { category: 'orderStatus' },

  // Dompet (top up & penarikan).
  'wallet.topup_approved': { category: 'wallet' },
  'wallet.topup_rejected': { category: 'wallet' },
  'wallet.topup_review': { category: 'wallet' },
  'wallet.withdrawal_completed': { category: 'wallet' },
  'wallet.withdrawal_rejected': { category: 'wallet' },
  'wallet.adjusted': { category: 'wallet' },
  'wallet.refund_charged': { category: 'wallet' },

  // Laporan, mitra, area.
  'report.submitted': { category: 'reports' },
  'report.resolved': { category: 'reports' },
  'partner.approved': { category: 'reports' },
  'partner.needs_fix': { category: 'reports' },
  'area.deactivated': { category: 'reports' },
  'area.available': { category: 'reports' },
};

/** Kunci `data` yang TIDAK boleh ikut ke payload push (jaga-jaga; data in-app saat ini sudah aman). */
const SENSITIVE_DATA_KEYS = new Set([
  'address',
  'deliveryAddress',
  'pickupAddress',
  'dropAddress',
  'pin',
  'amount',
  'total',
  'account',
  'accountNumber',
  'email',
  'phone',
  'lat',
  'lng',
]);

/**
 * Salin `data` notifikasi ke string map yang aman untuk FCM: buang null, buang kunci sensitif, dan
 * ganti `type` (jenis pekerjaan FOOD/PARCEL) menjadi `jobType` agar tidak menimpa `data.type`
 * (= type notifikasi) di payload push.
 */
export function safePushData(data: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(data ?? {})) {
    if (SENSITIVE_DATA_KEYS.has(k)) continue;
    // Hanya nilai primitif yang aman & berguna di payload FCM (data = string map).
    if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') continue;
    out[k === 'type' ? 'jobType' : k] = String(v);
  }
  return out;
}

/** Deep link relatif FE PWA dari type + data. FE service worker bisa memperhalus lewat `data`. */
export function deepLink(
  type: string,
  data: Record<string, unknown> | undefined,
): string | undefined {
  const id = typeof data?.id === 'string' ? data.id : undefined;
  if (type === OFFER_NEW) return '/kurir';
  if (type === 'order.new' || type === 'order.cancelled_by_customer' || type === 'order.settled') {
    return id ? `/merchant/pesanan/${id}` : '/merchant/pesanan';
  }
  if (type.startsWith('order.') || type === 'job.reassigned') {
    return id ? `/pesanan/${id}` : '/pesanan';
  }
  if (type.startsWith('parcel.')) return id ? `/kirim/${id}` : '/kirim';
  if (type.startsWith('wallet.')) return '/saldo';
  if (type.startsWith('report.')) return '/bantuan';
  if (type.startsWith('partner.')) return '/mitra/pendaftaran';
  if (type.startsWith('area.')) return '/';
  return undefined;
}
