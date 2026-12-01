import type { OrderStatus } from '@/infrastructure/prisma/generated/enums';

/**
 * State machine pesanan makanan (task.md Fase 6) — murni, tanpa I/O.
 *
 * PENDING_MERCHANT → ACCEPTED → COOKING → READY → PICKED_UP → DELIVERED
 * READY → PICKED_UP: warung "Serahkan ke kurir" (HAND_OVER) atau kurir "Ambil pesanan" (PICK_UP)
 * PENDING_MERCHANT → REJECTED (merchant)
 * PENDING_MERCHANT → AUTO_CANCELLED (5 menit tanpa respons)
 * PENDING_MERCHANT | ACCEPTED → CANCELLED_BY_CUSTOMER   ← hanya dua status ini
 */
export type OrderActor = 'CUSTOMER' | 'MERCHANT' | 'COURIER' | 'SYSTEM' | 'ADMIN';

export type OrderAction =
  | 'ACCEPT'
  | 'REJECT'
  | 'AUTO_CANCEL'
  | 'CANCEL'
  | 'START_COOKING'
  | 'MARK_READY'
  | 'HAND_OVER'
  | 'PICK_UP'
  | 'DELIVER'
  /** Keputusan tiket kendala (A05). */
  | 'ADMIN_COMPLETE'
  | 'ADMIN_CANCEL';

/** Tombol kurir (K02): transisi state machine + tahap "sudah tiba" (bukan transisi status). */
export type CourierOrderAction = OrderAction | 'ARRIVED_PICKUP' | 'ARRIVED_DROP';

interface Transition {
  from: readonly OrderStatus[];
  to: OrderStatus;
  actor: OrderActor;
}

export const TRANSITIONS: Record<OrderAction, Transition> = {
  ACCEPT: { from: ['PENDING_MERCHANT'], to: 'ACCEPTED', actor: 'MERCHANT' },
  REJECT: { from: ['PENDING_MERCHANT'], to: 'REJECTED', actor: 'MERCHANT' },
  AUTO_CANCEL: { from: ['PENDING_MERCHANT'], to: 'AUTO_CANCELLED', actor: 'SYSTEM' },
  CANCEL: {
    from: ['PENDING_MERCHANT', 'ACCEPTED'],
    to: 'CANCELLED_BY_CUSTOMER',
    actor: 'CUSTOMER',
  },
  START_COOKING: { from: ['ACCEPTED'], to: 'COOKING', actor: 'MERCHANT' },
  MARK_READY: { from: ['COOKING'], to: 'READY', actor: 'MERCHANT' },
  /** Warung menyerahkan ke kurir (cocokkan kode pesanan). */
  HAND_OVER: { from: ['READY'], to: 'PICKED_UP', actor: 'MERCHANT' },
  /** Kurir mengambil lewat aplikasi (cek semua item + foto bukti jemput). */
  PICK_UP: { from: ['READY'], to: 'PICKED_UP', actor: 'COURIER' },
  DELIVER: { from: ['PICKED_UP'], to: 'DELIVERED', actor: 'COURIER' },
  /** "Selesaikan order": warung & kurir dibayar. */
  ADMIN_COMPLETE: { from: ['PICKED_UP'], to: 'DELIVERED', actor: 'ADMIN' },
  /** "Batalkan pesanan": semua dana kembali ke pelanggan. */
  ADMIN_CANCEL: {
    from: ['PENDING_MERCHANT', 'ACCEPTED', 'COOKING', 'READY', 'PICKED_UP'],
    to: 'CANCELLED_BY_ADMIN',
    actor: 'ADMIN',
  },
};

/** Aksi yang mengembalikan saldo ditahan pelanggan secara penuh. */
export const REFUND_ACTIONS: ReadonlySet<OrderAction> = new Set([
  'REJECT',
  'AUTO_CANCEL',
  'CANCEL',
  'ADMIN_CANCEL',
]);

export const TERMINAL_STATUSES: readonly OrderStatus[] = [
  'DELIVERED',
  'REJECTED',
  'AUTO_CANCELLED',
  'CANCELLED_BY_CUSTOMER',
  'CANCELLED_BY_ADMIN',
];
export const ACTIVE_STATUSES: readonly OrderStatus[] = [
  'PENDING_MERCHANT',
  'ACCEPTED',
  'COOKING',
  'READY',
  'PICKED_UP',
];
export const CANCELLED_STATUSES: readonly OrderStatus[] = [
  'REJECTED',
  'AUTO_CANCELLED',
  'CANCELLED_BY_CUSTOMER',
  'CANCELLED_BY_ADMIN',
];

/** Kurir sedang menjemput/membawa pesanan: lokasi & ETA disiarkan, kurir dianggap sibuk untuk dispatch. */
export const COURIER_ACTIVE_STATUSES: readonly OrderStatus[] = [
  'ACCEPTED',
  'COOKING',
  'READY',
  'PICKED_UP',
];

/** Kurir bisa ditugaskan sejak diterima warung sampai siap diambil (dispatch Fase 8 mulai saat COOKING). */
export const COURIER_ASSIGNABLE: readonly OrderStatus[] = ['ACCEPTED', 'COOKING', 'READY'];

export class IllegalTransitionError extends Error {
  constructor(
    readonly from: OrderStatus,
    readonly action: OrderAction,
    readonly reason: 'STATUS' | 'ACTOR',
  ) {
    super(`Transisi ${action} tidak diizinkan dari ${from} (${reason})`);
  }
}

/** Status tujuan; melempar `IllegalTransitionError` bila status/aktor tidak sesuai tabel. */
export function nextStatus(from: OrderStatus, action: OrderAction, actor: OrderActor): OrderStatus {
  const t = TRANSITIONS[action];
  if (t.actor !== actor) throw new IllegalTransitionError(from, action, 'ACTOR');
  if (!t.from.includes(from)) throw new IllegalTransitionError(from, action, 'STATUS');
  return t.to;
}

export function canCustomerCancel(status: OrderStatus): boolean {
  return TRANSITIONS.CANCEL.from.includes(status);
}

/** Aksi yang tersedia untuk aktor pada status tertentu (dipakai respons untuk tombol FE). */
export function availableActions(status: OrderStatus, actor: OrderActor): OrderAction[] {
  return (Object.keys(TRANSITIONS) as OrderAction[]).filter(
    (a) => TRANSITIONS[a].actor === actor && TRANSITIONS[a].from.includes(status),
  );
}
