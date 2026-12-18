export const QUEUE_PREFIX = 'antarin';

/** Token DI koneksi Redis bersama BullMQ (QueueConnectionModule). */
export const BULL_CONNECTION = Symbol('BULL_CONNECTION');

export const QueueName = {
  MAIL: 'mail',
  /** Penghapusan aset Cloudinary & pembersihan aset yatim. */
  ASSETS: 'assets',
  /** Pembersihan draft pendaftaran mitra yang ditinggal. */
  PARTNERS: 'partners',
  /** Kedaluwarsa top up 24 jam. */
  TOPUPS: 'topups',
  /** Batal otomatis pesanan 5 menit (warung tidak merespons). */
  ORDERS: 'orders',
  /** Buka otomatis setelah "tutup sementara" warung. */
  SHOPS: 'shops',
  /** Kiriman tanpa kurir 15 menit → NO_COURIER. */
  PARCELS: 'parcels',
  /** Pencarian kurir berantai + timeout tawaran 20 dtk. */
  DISPATCH: 'dispatch',
  /** Pembersihan jejak perjalanan. */
  TRACKING: 'tracking',
  /** Pengiriman push notification (FCM) — Fase 9b. */
  PUSH: 'push',
} as const;

/** Prioritas BullMQ: angka kecil = lebih dulu. */
export const JobPriority = {
  HIGH: 1,
  NORMAL: 5,
  LOW: 10,
} as const;
