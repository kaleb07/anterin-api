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
  at: Date;
}
