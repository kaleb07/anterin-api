import { type CancelledBy, type CourierStage, shortAddress } from '@/common/types/courier-job';
import type { Order, OrderItem } from '@/infrastructure/prisma/generated/client';
import type { OrderStatus } from '@/infrastructure/prisma/generated/enums';
import {
  type CourierOrderAction,
  type OrderActor,
  CANCELLED_STATUSES,
  TERMINAL_STATUSES,
  availableActions,
} from './order-state-machine';
import type {
  CourierTimelineStep,
  OrderEtaResponse,
  OrderItemResponse,
  OrderTimelineStep,
} from './dto/order.dto';

const CUSTOMER_LABEL: Record<OrderStatus, string> = {
  PENDING_MERCHANT: 'Menunggu warung',
  ACCEPTED: 'Diterima warung',
  COOKING: 'Sedang dimasak',
  READY: 'Menunggu kurir',
  PICKED_UP: 'Dalam perjalanan',
  DELIVERED: 'Selesai',
  REJECTED: 'Ditolak warung',
  AUTO_CANCELLED: 'Batal otomatis',
  CANCELLED_BY_CUSTOMER: 'Dibatalkan',
  CANCELLED_BY_ADMIN: 'Dibatalkan admin',
};

const MERCHANT_LABEL: Record<OrderStatus, string> = {
  PENDING_MERCHANT: 'Baru',
  ACCEPTED: 'Diterima',
  COOKING: 'Dimasak',
  READY: 'Siap',
  PICKED_UP: 'Diambil',
  DELIVERED: 'Selesai',
  REJECTED: 'Ditolak',
  AUTO_CANCELLED: 'Batal otomatis',
  CANCELLED_BY_CUSTOMER: 'Dibatalkan pelanggan',
  CANCELLED_BY_ADMIN: 'Dibatalkan admin',
};

const COURIER_LABEL: Record<OrderStatus, string> = {
  ...CUSTOMER_LABEL,
  ACCEPTED: 'Ke warung',
  COOKING: 'Ke warung',
  READY: 'Ambil pesanan',
  PICKED_UP: 'Antar',
};

export function statusLabel(status: OrderStatus, actor: OrderActor): string {
  if (actor === 'MERCHANT') return MERCHANT_LABEL[status];
  if (actor === 'COURIER') return COURIER_LABEL[status];
  return CUSTOMER_LABEL[status];
}

/** "Laras Wulandari" → "Laras W." (privasi pelanggan untuk warung & kurir). */
export function shortName(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length < 2) return parts[0] ?? '';
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

/** Waktu masak default sebelum warung memilih "Siap dalam". */
export const DEFAULT_PREP_MINUTES = 15;
/** Lebar rentang estimasi tiba ("12.45–12.55"). */
export const ETA_WINDOW_MINUTES = 10;

type EtaOrder = Pick<
  Order,
  'status' | 'createdAt' | 'acceptedAt' | 'prepMinutes' | 'readyAt' | 'pickedUpAt' | 'travelMinutes'
>;

/** Estimasi tiba (04c/05c) — kasar sampai ETA live Fase 8. */
export function estimateArrival(o: EtaOrder, now: Date = new Date()): OrderEtaResponse | null {
  if (TERMINAL_STATUSES.includes(o.status)) return null;
  const min = 60_000;
  let departAt: number;
  if (o.status === 'PICKED_UP' && o.pickedUpAt) {
    departAt = o.pickedUpAt.getTime();
  } else if (o.status === 'READY' && o.readyAt) {
    departAt = Math.max(o.readyAt.getTime(), now.getTime());
  } else if (o.acceptedAt) {
    departAt = Math.max(
      o.acceptedAt.getTime() + (o.prepMinutes ?? DEFAULT_PREP_MINUTES) * min,
      now.getTime(),
    );
  } else {
    departAt = Math.max(o.createdAt.getTime(), now.getTime()) + DEFAULT_PREP_MINUTES * min;
  }
  const earliest = departAt + o.travelMinutes * min;
  return { earliest: new Date(earliest), latest: new Date(earliest + ETA_WINDOW_MINUTES * min) };
}

type TimelineOrder = Pick<
  Order,
  | 'status'
  | 'createdAt'
  | 'acceptedAt'
  | 'cookingAt'
  | 'readyAt'
  | 'pickedUpAt'
  | 'deliveredAt'
  | 'cancelledAt'
>;

/** Timeline 05c/06c/06d. Langkah yang belum terjadi `at = null`; pesanan batal berakhir di CANCELLED. */
export function timeline(o: TimelineOrder): OrderTimelineStep[] {
  const steps: OrderTimelineStep[] = [
    { step: 'CREATED', label: 'Pesanan dibuat', at: o.createdAt },
    { step: 'ACCEPTED', label: 'Diterima warung', at: o.acceptedAt },
    { step: 'COOKING', label: 'Sedang dimasak', at: o.cookingAt },
    { step: 'READY', label: 'Siap diambil', at: o.readyAt },
    { step: 'PICKED_UP', label: 'Diambil kurir', at: o.pickedUpAt },
    { step: 'DELIVERED', label: 'Pesanan sampai', at: o.deliveredAt },
  ];
  if (!CANCELLED_STATUSES.includes(o.status)) return steps;
  return [
    ...steps.filter((s) => s.at !== null),
    { step: 'CANCELLED', label: CUSTOMER_LABEL[o.status], at: o.cancelledAt },
  ];
}

export function itemResponse(i: OrderItem, photoUrl: string | null = null): OrderItemResponse {
  return {
    id: i.id,
    menuItemId: i.menuItemId,
    name: i.name,
    qty: i.qty,
    unitPrice: i.unitPrice,
    effectiveUnitPrice: i.effectiveUnitPrice,
    lineTotal: i.lineTotal,
    note: i.note,
    removed: i.removedAt !== null,
    photoUrl,
  };
}

export function baseResponse<I extends OrderItem>(
  o: Order & { items: I[] },
  actor: OrderActor,
  /** Foto menu per item (opsional; tanpa → photoUrl null). */
  photoOf?: (i: I) => string | null,
) {
  return {
    id: o.id,
    code: o.code,
    status: o.status,
    statusLabel: statusLabel(o.status, actor),
    items: o.items.map((i) => itemResponse(i, photoOf?.(i) ?? null)),
    shopNote: o.shopNote,
    cancelReason: o.cancelReason,
    cancelNote: o.cancelNote,
    cancelledAt: o.cancelledAt,
    actions: availableActions(o.status, actor),
    createdAt: o.createdAt,
  };
}

// ───────────── Kurir (K02) ─────────────

/** Status saat kurir boleh "Saya sudah di warung" (sebelum pesanan diambil). */
export const ARRIVE_PICKUP_STATUSES: readonly OrderStatus[] = ['ACCEPTED', 'COOKING', 'READY'];

type StageOrder = Pick<Order, 'status' | 'courierArrivedPickupAt' | 'courierArrivedDropAt'>;

/** Tahap kurir: menuju warung → di warung → menuju pelanggan → di tujuan → selesai/batal. */
export function courierStage(o: StageOrder): CourierStage {
  if (CANCELLED_STATUSES.includes(o.status)) return 'CANCELLED';
  if (o.status === 'DELIVERED') return 'DONE';
  if (o.status === 'PICKED_UP') return o.courierArrivedDropAt ? 'AT_DROP' : 'TO_DROP';
  return o.courierArrivedPickupAt && ARRIVE_PICKUP_STATUSES.includes(o.status)
    ? 'AT_PICKUP'
    : 'TO_PICKUP';
}

/** Urutan tombol: ARRIVED_PICKUP → PICK_UP (hanya saat READY) → ARRIVED_DROP → DELIVER. */
export function courierActions(o: StageOrder): CourierOrderAction[] {
  const actions: CourierOrderAction[] = [];
  if (ARRIVE_PICKUP_STATUSES.includes(o.status) && !o.courierArrivedPickupAt) {
    actions.push('ARRIVED_PICKUP');
  }
  const base = availableActions(o.status, 'COURIER');
  if (base.includes('PICK_UP')) actions.push('PICK_UP');
  if (o.status === 'PICKED_UP' && !o.courierArrivedDropAt) actions.push('ARRIVED_DROP');
  if (base.includes('DELIVER')) actions.push('DELIVER');
  return actions;
}

/** Siapa yang membatalkan pesanan (socket `job:cancelled`). */
export function orderCancelledBy(status: OrderStatus): CancelledBy {
  switch (status) {
    case 'CANCELLED_BY_CUSTOMER':
      return 'CUSTOMER';
    case 'REJECTED':
      return 'MERCHANT';
    case 'CANCELLED_BY_ADMIN':
      return 'ADMIN';
    default:
      return 'SYSTEM';
  }
}

type CourierTimelineOrder = Pick<
  Order,
  | 'status'
  | 'shopName'
  | 'deliveryAddress'
  | 'courierAssignedAt'
  | 'pickedUpAt'
  | 'deliveredAt'
  | 'cancelledAt'
>;

/**
 * Timeline kurir (K02/K04): Order diterima → Diambil (warung) → Dalam perjalanan (alamat antar)
 * → Diserahkan. Makanan langsung berangkat saat diambil, jadi "Dalam perjalanan" = waktu diambil.
 * Pesanan batal: hanya langkah yang terjadi + CANCELLED.
 */
export function courierTimeline(o: CourierTimelineOrder): CourierTimelineStep[] {
  const drop = shortAddress(o.deliveryAddress);
  const steps: CourierTimelineStep[] = [
    { step: 'ASSIGNED', label: 'Order diterima', at: o.courierAssignedAt, place: null },
    { step: 'PICKED_UP', label: 'Diambil', at: o.pickedUpAt, place: o.shopName },
    { step: 'IN_TRANSIT', label: 'Dalam perjalanan', at: o.pickedUpAt, place: drop },
    { step: 'DELIVERED', label: 'Diserahkan', at: o.deliveredAt, place: drop },
  ];
  if (!CANCELLED_STATUSES.includes(o.status)) return steps;
  return [
    ...steps.filter((s) => s.at !== null),
    { step: 'CANCELLED', label: CUSTOMER_LABEL[o.status], at: o.cancelledAt, place: null },
  ];
}
