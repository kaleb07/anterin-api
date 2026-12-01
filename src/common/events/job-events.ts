import type { CourierStage } from '@/common/types/courier-job';

/**
 * Event in-process (EventEmitter2) untuk efek samping status pekerjaan kurir — dipancarkan
 * SETELAH transaksi commit oleh modul orders & parcels, didengar dispatch (mulai/hentikan
 * pencarian kurir) dan tracking (siaran `status` ke room Socket.IO).
 */
export const JOB_STATUS_EVENT = 'job.status';

export type JobType = 'FOOD' | 'PARCEL';

export interface JobStatusEvent {
  type: JobType;
  id: string;
  code: string;
  /** Status baru (OrderStatus / ParcelStatus). */
  status: string;
  /** null = baru dibuat. */
  prevStatus: string | null;
  courierId: string | null;
  /** Pelanggan / pengirim. */
  customerId: string;
  /** Kurir baru ditugaskan (status tidak berubah untuk pesanan makanan). */
  courierAssigned?: boolean;
  /**
   * Kurir dilepas admin (keputusan tiket "Ganti kurir") sebelum pesanan diambil. `courierId`
   * event sudah null; ini kurir lama + tahapnya sesaat sebelum dilepas. Makanan: status tidak
   * berubah; kiriman: ASSIGNED → SEARCHING_COURIER.
   */
  courierUnassigned?: CourierUnassigned;
  at: Date;
}

export interface CourierUnassigned {
  courierId: string;
  /** Tahap kurir lama sesaat sebelum dilepas (`stageAtCancel` di `job:cancelled`). */
  stage: CourierStage;
  /** Catatan admin untuk kurir lama, null bila tidak ada. */
  note: string | null;
}

/** Catatan jejak (order_events/parcel_events) saat kurir dilepas: `COURIER_UNASSIGNED:<courierId>`. */
export const COURIER_UNASSIGNED_NOTE = 'COURIER_UNASSIGNED:';

/** Alasan `job:cancelled` untuk kurir lama saat admin mengganti kurir. */
export const REASSIGNED_REASON = 'REASSIGNED';
