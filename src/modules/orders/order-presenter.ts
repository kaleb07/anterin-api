import type { Order, OrderItem } from '@/infrastructure/prisma/generated/client';
import type { OrderStatus } from '@/infrastructure/prisma/generated/enums';
import {
  type OrderActor,
  CANCELLED_STATUSES,
  TERMINAL_STATUSES,
  availableActions,
} from './order-state-machine';
import type { OrderEtaResponse, OrderItemResponse, OrderTimelineStep } from './dto/order.dto';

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

export function itemResponse(i: OrderItem): OrderItemResponse {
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
  };
}

export function baseResponse(o: Order & { items: OrderItem[] }, actor: OrderActor) {
  return {
    id: o.id,
    code: o.code,
    status: o.status,
    statusLabel: statusLabel(o.status, actor),
    items: o.items.map(itemResponse),
    shopNote: o.shopNote,
    cancelReason: o.cancelReason,
    cancelNote: o.cancelNote,
    cancelledAt: o.cancelledAt,
    actions: availableActions(o.status, actor),
    createdAt: o.createdAt,
  };
}
