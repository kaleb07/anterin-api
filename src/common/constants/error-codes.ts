/**
 * Kode error stabil yang dikonsumsi FE (`{ code, message, details }`).
 * Tambahkan kode domain di sini agar terdokumentasi di satu tempat.
 */
export const ErrorCode = {
  BAD_REQUEST: 'BAD_REQUEST',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  REQUEST_TIMEOUT: 'REQUEST_TIMEOUT',
  CONFLICT: 'CONFLICT',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  UNPROCESSABLE_ENTITY: 'UNPROCESSABLE_ENTITY',
  TOO_MANY_REQUESTS: 'TOO_MANY_REQUESTS',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',

  // ── Auth & akun (Fase 2) ──
  /** 401 – email/sandi salah. details: { remainingAttempts } */
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  /** 423 – terlalu banyak gagal login. details: { retryAfterSec } */
  ACCOUNT_LOCKED: 'ACCOUNT_LOCKED',
  /** 403 – layar 00a. details: { email (tersamar) } */
  EMAIL_UNVERIFIED: 'EMAIL_UNVERIFIED',
  /** 403 – role di form masuk tidak cocok dengan akun. details: { accountRole } */
  ROLE_MISMATCH: 'ROLE_MISMATCH',
  ACCOUNT_SUSPENDED: 'ACCOUNT_SUSPENDED',
  EMAIL_TAKEN: 'EMAIL_TAKEN',
  /** 401 – access token tidak ada/kedaluwarsa/dicabut. */
  TOKEN_INVALID: 'TOKEN_INVALID',
  /** 401 – refresh token tidak valid / kedaluwarsa. */
  REFRESH_INVALID: 'REFRESH_INVALID',
  /** 401 – refresh token lama dipakai ulang → semua sesi dicabut. */
  REFRESH_REUSED: 'REFRESH_REUSED',
  /** 400 – kode OTP salah. details: { remainingAttempts } */
  OTP_INVALID: 'OTP_INVALID',
  /** 400 – kode OTP kedaluwarsa / tidak ada. */
  OTP_EXPIRED: 'OTP_EXPIRED',
  /** 423 – 5x salah; minta kode baru. */
  OTP_LOCKED: 'OTP_LOCKED',
  /** 429 – kirim ulang terlalu cepat. details: { retryAfterSec } */
  OTP_COOLDOWN: 'OTP_COOLDOWN',
  /** 429 – kuota kirim OTP per email habis. details: { retryAfterSec } */
  OTP_QUOTA_EXCEEDED: 'OTP_QUOTA_EXCEEDED',
  /** 409 – admin minta OTP CHANGE_EMAIL, tapi user belum meminta ganti email (email baru belum ada). */
  OTP_NOT_REQUESTED: 'OTP_NOT_REQUESTED',
  RESET_TOKEN_INVALID: 'RESET_TOKEN_INVALID',
  PASSWORD_INCORRECT: 'PASSWORD_INCORRECT',
  PASSWORD_REUSED: 'PASSWORD_REUSED',
  ALREADY_VERIFIED: 'ALREADY_VERIFIED',
  /** 409 – DELETE /me ditolak. details: { reasons: string[] } */
  ACCOUNT_DELETE_BLOCKED: 'ACCOUNT_DELETE_BLOCKED',
  ADDRESS_LIMIT: 'ADDRESS_LIMIT',
  BANK_ACCOUNT_LIMIT: 'BANK_ACCOUNT_LIMIT',
  BANK_ACCOUNT_DUPLICATE: 'BANK_ACCOUNT_DUPLICATE',
  INVALID_LOCATION: 'INVALID_LOCATION',

  // ── Upload, mitra & katalog (Fase 3) ──
  UPLOAD_INVALID: 'UPLOAD_INVALID',
  UPLOAD_PURPOSE_FORBIDDEN: 'UPLOAD_PURPOSE_FORBIDDEN',
  /**
   * 403 – fitur operasional mitra (online, terima pesanan, buka toko, tarik saldo) sebelum
   * pendaftaran disetujui admin. details: { applicationStatus }
   */
  PARTNER_NOT_APPROVED: 'PARTNER_NOT_APPROVED',
  /** 409 – langkah pendaftaran tidak bisa diubah pada status ini. */
  APPLICATION_NOT_EDITABLE: 'APPLICATION_NOT_EDITABLE',
  /** 400 – data/dokumen wajib belum lengkap. details: { missing: string[] } */
  APPLICATION_INCOMPLETE: 'APPLICATION_INCOMPLETE',
  /** 409 – keputusan admin tidak konsisten (mis. setujui padahal ada item ditolak). */
  REVIEW_INVALID: 'REVIEW_INVALID',
  SHOP_NOT_FOUND: 'SHOP_NOT_FOUND',
  /** 409 – warung tutup / di luar jam / libur / istirahat / belum aktif (dipakai checkout). details: { reason, nextOpenAt } */
  SHOP_CLOSED: 'SHOP_CLOSED',
  /** 409 – pesanan berjalan warung sudah mencapai batas (maxActiveOrders); coba lagi nanti. */
  SHOP_BUSY: 'SHOP_BUSY',
  MENU_ITEM_UNAVAILABLE: 'MENU_ITEM_UNAVAILABLE',
  /** 400 – kategori menu (global) tidak ada / nonaktif saat dipilih untuk menu. details: [{ field, messages }] */
  MENU_CATEGORY_INVALID: 'MENU_CATEGORY_INVALID',

  // ── Kategori global dikelola admin ──
  /** 409 – nama kategori (menu/warung) sudah dipakai (tanpa membedakan huruf besar/kecil). */
  CATEGORY_NAME_TAKEN: 'CATEGORY_NAME_TAKEN',
  /** 409 – slug kategori warung sudah dipakai. */
  CATEGORY_SLUG_TAKEN: 'CATEGORY_SLUG_TAKEN',
  /** 409 – kategori masih dipakai menu/warung; nonaktifkan saja. details: { itemCount } | { shopCount } */
  CATEGORY_IN_USE: 'CATEGORY_IN_USE',

  // ── Promo & harga (Fase 4) ──
  /** 400 – data promo tidak valid. details: [{ field, messages }] */
  PROMO_INVALID: 'PROMO_INVALID',
  /** 409 – transisi status promo tidak diizinkan. */
  PROMO_NOT_EDITABLE: 'PROMO_NOT_EDITABLE',
  /** 409 – promo sudah dipakai, tidak bisa dihapus. */
  PROMO_IN_USE: 'PROMO_IN_USE',
  /** 409 – promo pilihan tidak berlaku saat checkout. details: { reason, message? } */
  PROMO_NOT_APPLICABLE: 'PROMO_NOT_APPLICABLE',

  // ── Wallet & ledger (Fase 5) ──
  /** 409 – saldo tersedia tidak cukup. */
  INSUFFICIENT_BALANCE: 'INSUFFICIENT_BALANCE',
  /** 409 – aksi top up tidak sesuai statusnya (mis. menyetujui yang sudah kedaluwarsa). */
  TOPUP_INVALID_STATE: 'TOPUP_INVALID_STATE',
  /** 409 – terlalu banyak top up yang masih terbuka. */
  TOPUP_LIMIT: 'TOPUP_LIMIT',
  WITHDRAWAL_INVALID_STATE: 'WITHDRAWAL_INVALID_STATE',
  /** 400 – header Idempotency-Key wajib untuk operasi uang. */
  IDEMPOTENCY_KEY_REQUIRED: 'IDEMPOTENCY_KEY_REQUIRED',
  /** 409 – key sama dipakai untuk request berbeda / masih diproses. */
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',

  // ── Pesanan (Fase 6) ──
  /** 409 – total berubah sejak layar konfirmasi (harga/promo/ongkir). details: { total, quote } */
  ORDER_PRICE_CHANGED: 'ORDER_PRICE_CHANGED',
  /** 409 – aksi tidak sesuai status pesanan (state machine). details: { status } */
  ORDER_INVALID_TRANSITION: 'ORDER_INVALID_TRANSITION',
  /** 409 – pesanan sudah mulai dimasak, tidak bisa dibatalkan pelanggan. details: { status } */
  ORDER_NOT_CANCELLABLE: 'ORDER_NOT_CANCELLABLE',
  /** 409 – belum ada kurir yang ditugaskan (serah terima). */
  ORDER_COURIER_NOT_ASSIGNED: 'ORDER_COURIER_NOT_ASSIGNED',
  /** 409 – alamat lebih jauh dari jarak maksimal (A09). details: { distanceKm, maxDistanceKm } */
  DELIVERY_TOO_FAR: 'DELIVERY_TOO_FAR',

  // ── Kirim barang (Fase 7) ──
  /** 409 – aksi tidak sesuai status kiriman. details: { status } */
  PARCEL_INVALID_TRANSITION: 'PARCEL_INVALID_TRANSITION',
  /** 409 – paket sudah diambil kurir, tidak bisa dibatalkan. details: { status } */
  PARCEL_NOT_CANCELLABLE: 'PARCEL_NOT_CANCELLABLE',
  /** 400 – PIN serah terima salah. details: { remainingAttempts } */
  PARCEL_PIN_INVALID: 'PARCEL_PIN_INVALID',
  /** 423 – PIN salah 5×, kiriman terkunci & tiket dibuat. details: { ticketCode } */
  PARCEL_PIN_LOCKED: 'PARCEL_PIN_LOCKED',

  // ── Dispatch & tracking (Fase 8) ──
  /** 409 – lokasi kurir ditolak. details: { reason: OFFLINE | TOO_FREQUENT | IMPLAUSIBLE_JUMP } */
  LOCATION_REJECTED: 'LOCATION_REJECTED',
  /** 409 – tawaran sudah lewat 20 dtk / sudah direspons. */
  OFFER_EXPIRED: 'OFFER_EXPIRED',
  /** 409 – order sudah tidak tersedia (batal / diambil kurir lain). */
  OFFER_UNAVAILABLE: 'OFFER_UNAVAILABLE',
  /** 409 – kurir offline (mis. offline otomatis karena tidak aktif) saat menerima tawaran. */
  COURIER_OFFLINE: 'COURIER_OFFLINE',
  /** 409 – kurir tidak bisa offline selama masih ada order/kiriman berjalan. details: { type, id, code } */
  COURIER_HAS_ACTIVE_JOB: 'COURIER_HAS_ACTIVE_JOB',

  // ── Komunikasi & kualitas (Fase 9) ──
  /** 409 – chat ditutup karena pesanan sudah berakhir. */
  CHAT_CLOSED: 'CHAT_CLOSED',
  /** 409 – chat belum bisa dibuka (kurir belum ditugaskan / kiriman tanpa warung). */
  CHAT_UNAVAILABLE: 'CHAT_UNAVAILABLE',
  /** 409 – ulasan hanya untuk pesanan selesai ≤7 hari & belum diulas. details: { reason } */
  REVIEW_NOT_ALLOWED: 'REVIEW_NOT_ALLOWED',
  /** 409 – laporan tidak bisa dibuat (di luar 7 hari, status tidak sesuai, sudah ada laporan terbuka). details: { reason } */
  REPORT_NOT_ALLOWED: 'REPORT_NOT_ALLOWED',
  /** 409 – keputusan tiket tidak sesuai (sudah selesai, aksi tidak cocok dengan status pesanan). */
  TICKET_INVALID_STATE: 'TICKET_INVALID_STATE',
  /** 400 – refund melebihi nilai item/pesanan yang tersisa. details: { maxRefund } */
  REFUND_EXCEEDS_LIMIT: 'REFUND_EXCEEDS_LIMIT',

  // ── Admin, template & pengaturan (Fase 10) ──
  /** 409 – tidak ada draf/versi untuk diterbitkan. */
  TEMPLATE_NOTHING_TO_PUBLISH: 'TEMPLATE_NOTHING_TO_PUBLISH',
  /** 409 – aksi admin terhadap pengguna tidak sesuai (mis. menangguhkan admin/diri sendiri). */
  USER_ACTION_NOT_ALLOWED: 'USER_ACTION_NOT_ALLOWED',

  // ── Area layanan (Fase 10b) ──
  /** 409 – titik di luar area / layanan tidak tersedia. details: { point: PICKUP|DROP, reason, area } */
  AREA_UNAVAILABLE: 'AREA_UNAVAILABLE',
  /** 409 – area nonaktif. details: { point, area } */
  AREA_INACTIVE: 'AREA_INACTIVE',
  /** 409 – di luar jam operasional area. details: { point, area, nextOpenAt } */
  AREA_CLOSED: 'AREA_CLOSED',
  /** 409 – poligon tumpang tindih dengan area aktif lain. details: { overlaps: string[] } */
  AREA_OVERLAP: 'AREA_OVERLAP',
  /** 409 – area masih dipakai pesanan/kurir; nonaktifkan saja. details: { orders, parcels, couriers } */
  AREA_IN_USE: 'AREA_IN_USE',
  /** 409 – daftar tunggu: titik sudah di dalam area aktif. details: { area: { id, name, city } } */
  AREA_ALREADY_AVAILABLE: 'AREA_ALREADY_AVAILABLE',
} as const;

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Kode & pesan default per HTTP status untuk exception yang tidak membawa kode sendiri. */
export const DEFAULT_ERRORS: Record<number, { code: string; message: string }> = {
  400: { code: ErrorCode.BAD_REQUEST, message: 'Permintaan tidak valid.' },
  401: { code: ErrorCode.UNAUTHORIZED, message: 'Silakan masuk terlebih dahulu.' },
  403: { code: ErrorCode.FORBIDDEN, message: 'Kamu tidak punya akses ke sumber ini.' },
  404: { code: ErrorCode.NOT_FOUND, message: 'Data tidak ditemukan.' },
  405: { code: ErrorCode.METHOD_NOT_ALLOWED, message: 'Metode tidak diizinkan.' },
  408: { code: ErrorCode.REQUEST_TIMEOUT, message: 'Permintaan terlalu lama, coba lagi.' },
  409: { code: ErrorCode.CONFLICT, message: 'Terjadi konflik data, coba lagi.' },
  413: { code: ErrorCode.PAYLOAD_TOO_LARGE, message: 'Ukuran data terlalu besar.' },
  415: { code: ErrorCode.UNSUPPORTED_MEDIA_TYPE, message: 'Format data tidak didukung.' },
  423: { code: 'LOCKED', message: 'Sementara dikunci, coba lagi nanti.' },
  422: { code: ErrorCode.UNPROCESSABLE_ENTITY, message: 'Data tidak dapat diproses.' },
  429: {
    code: ErrorCode.TOO_MANY_REQUESTS,
    message: 'Terlalu banyak permintaan, coba lagi nanti.',
  },
  500: { code: ErrorCode.INTERNAL_ERROR, message: 'Terjadi kesalahan pada server.' },
  503: { code: ErrorCode.SERVICE_UNAVAILABLE, message: 'Layanan sedang tidak tersedia.' },
};

export function defaultErrorFor(status: number): { code: string; message: string } {
  return (
    DEFAULT_ERRORS[status] ??
    (status >= 500
      ? DEFAULT_ERRORS[500]
      : { code: ErrorCode.BAD_REQUEST, message: 'Permintaan tidak valid.' })
  );
}
