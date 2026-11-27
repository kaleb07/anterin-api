export const QUEUE_PREFIX = 'antarin';

export const QueueName = {
  MAIL: 'mail',
  /** Penghapusan aset Cloudinary & pembersihan aset yatim. */
  ASSETS: 'assets',
  /** Pembersihan draft pendaftaran mitra yang ditinggal. */
  PARTNERS: 'partners',
} as const;

/** Prioritas BullMQ: angka kecil = lebih dulu. */
export const JobPriority = {
  HIGH: 1,
  NORMAL: 5,
  LOW: 10,
} as const;
