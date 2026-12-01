import type { TicketResolution, TicketStatus } from '@/infrastructure/prisma/generated/enums';
import type { JobKind } from './report-categories';

/**
 * Aturan keputusan tiket admin (A05) — murni, tanpa I/O: aksi yang tersedia per status pekerjaan,
 * dampak dana tiap aksi, dan eskalasi.
 */

export interface ActionJob {
  kind: JobKind;
  status: string;
  /** Pesanan/kiriman masih berjalan. */
  active: boolean;
  courierId: string | null;
}

/** "Ganti kurir" hanya sebelum pesanan/paket diambil kurir. */
export const REASSIGNABLE_STATUSES: Record<JobKind, readonly string[]> = {
  FOOD: ['ACCEPTED', 'COOKING', 'READY'],
  PARCEL: ['ASSIGNED'],
};

export function canReassignCourier(job: ActionJob): boolean {
  return job.courierId !== null && REASSIGNABLE_STATUSES[job.kind].includes(job.status);
}

/** Aksi keputusan yang tersedia (urutan = urutan tombol). `cap` = sisa batas refund. */
export function ticketActions(job: ActionJob, cap: number): TicketResolution[] {
  const actions: TicketResolution[] = [];
  if (job.status === 'DELIVERED' && cap > 0) actions.push('REFUND');
  if (
    (job.kind === 'FOOD' && job.status === 'PICKED_UP') ||
    (job.kind === 'PARCEL' && job.status === 'IN_TRANSIT')
  ) {
    actions.push('COMPLETE_JOB');
  }
  if (canReassignCourier(job)) actions.push('REASSIGN_COURIER');
  if (job.active) actions.push('CANCEL_JOB');
  actions.push('NO_ACTION');
  return actions;
}

export interface ImpactJob {
  kind: JobKind;
  total: number;
  merchantEarning: number;
  courierEarning: number;
  /** Bagian platform (bisa negatif bila potongan ongkir platform > komisi + potongan kurir). */
  platformEarning: number;
}

export interface TicketImpact {
  /** "Selesaikan order": yang diterima warung, kurir, dan komisi platform. */
  COMPLETE_JOB?: { merchant: number; courier: number; commission: number };
  /** "Batalkan pesanan": seluruh dana ditahan kembali ke pelanggan. */
  CANCEL_JOB?: { refundToCustomer: number };
  REFUND?: { max: number };
  /** Tanpa perpindahan dana. */
  REASSIGN_COURIER?: Record<string, never>;
}

/** Dampak dana — hanya untuk aksi yang ada di `actions`. */
export function ticketImpact(
  actions: readonly TicketResolution[],
  job: ImpactJob,
  cap: number,
): TicketImpact {
  const impact: TicketImpact = {};
  if (actions.includes('COMPLETE_JOB')) {
    impact.COMPLETE_JOB = {
      merchant: job.kind === 'FOOD' ? job.merchantEarning : 0,
      courier: job.courierEarning,
      commission: job.platformEarning,
    };
  }
  if (actions.includes('CANCEL_JOB')) impact.CANCEL_JOB = { refundToCustomer: job.total };
  if (actions.includes('REFUND')) impact.REFUND = { max: cap };
  if (actions.includes('REASSIGN_COURIER')) impact.REASSIGN_COURIER = {};
  return impact;
}

/** Eskalasi hanya untuk tiket yang belum selesai; eskalasi ulang dari IN_PROGRESS boleh. */
export const ESCALATABLE_STATUSES: readonly TicketStatus[] = ['OPEN', 'IN_PROGRESS'];

export function canEscalate(status: TicketStatus): boolean {
  return ESCALATABLE_STATUSES.includes(status);
}

/** Lewat SLA: belum selesai dan `slaDueAt` sudah lewat. */
export function isTicketOverdue(
  t: { status: TicketStatus; slaDueAt: Date },
  now: Date = new Date(),
): boolean {
  return t.status !== 'RESOLVED' && t.slaDueAt.getTime() < now.getTime();
}
