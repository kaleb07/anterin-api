/**
 * Tahap pekerjaan kurir (K02/K13) — sama untuk makanan & kirim barang, dipakai FE untuk memilih
 * layar: menuju jemput → di lokasi jemput → menuju tujuan → di tujuan → selesai / batal.
 */
export const COURIER_STAGES = [
  'TO_PICKUP',
  'AT_PICKUP',
  'TO_DROP',
  'AT_DROP',
  'DONE',
  'CANCELLED',
] as const;
export type CourierStage = (typeof COURIER_STAGES)[number];

/** Siapa yang membatalkan pekerjaan yang sudah ditugaskan ke kurir (socket `job:cancelled`). */
export type CancelledBy = 'CUSTOMER' | 'SENDER' | 'MERCHANT' | 'ADMIN' | 'SYSTEM';

/** "Jl. Melati No. 12, Sukajadi, Bandung" → "Jl. Melati No. 12" (judul riwayat & timeline kurir). */
export function shortAddress(address: string): string {
  return address.split(',')[0].trim();
}

/** Pekerjaan aktif kurir (GET /courier/jobs/current, 409 COURIER_HAS_ACTIVE_JOB). */
export interface CourierJobRef {
  type: 'FOOD' | 'PARCEL';
  id: string;
  code: string;
  status: string;
  stage: CourierStage;
  /** Waktu kurir ditugaskan (urutan bila — tidak seharusnya — ada lebih dari satu). */
  assignedAt: Date | null;
}
