import type { Order } from '@/infrastructure/prisma/generated/client';
import type { OrderStatus } from '@/infrastructure/prisma/generated/enums';
import {
  courierActions,
  courierStage,
  courierTimeline,
  orderCancelledBy,
} from '../order-presenter';

const T = (h: number) => new Date(Date.UTC(2026, 11, 2, h));

const order = (status: OrderStatus, over: Partial<Order> = {}) =>
  ({
    status,
    shopName: 'Bakmi Jaya',
    deliveryAddress: 'Jl. Melati No. 12, Sukajadi, Bandung',
    courierArrivedPickupAt: null,
    courierArrivedDropAt: null,
    courierAssignedAt: T(1),
    pickedUpAt: null,
    deliveredAt: null,
    cancelledAt: null,
    ...over,
  }) as Order;

describe('tahap kurir pesanan makanan', () => {
  it('menuju warung → di warung → menuju pelanggan → di tujuan → selesai', () => {
    expect(courierStage(order('COOKING'))).toBe('TO_PICKUP');
    expect(courierStage(order('READY', { courierArrivedPickupAt: T(2) }))).toBe('AT_PICKUP');
    expect(courierStage(order('PICKED_UP', { courierArrivedPickupAt: T(2) }))).toBe('TO_DROP');
    expect(courierStage(order('PICKED_UP', { courierArrivedDropAt: T(3) }))).toBe('AT_DROP');
    expect(courierStage(order('DELIVERED'))).toBe('DONE');
    const cancelled: OrderStatus[] = [
      'REJECTED',
      'AUTO_CANCELLED',
      'CANCELLED_BY_CUSTOMER',
      'CANCELLED_BY_ADMIN',
    ];
    for (const s of cancelled) {
      expect(courierStage(order(s, { courierArrivedPickupAt: T(2) }))).toBe('CANCELLED');
    }
  });

  it('tombol: tiba di warung (sekali) → ambil (hanya READY) → tiba di tujuan (sekali) → serahkan', () => {
    expect(courierActions(order('ACCEPTED'))).toEqual(['ARRIVED_PICKUP']);
    expect(courierActions(order('COOKING', { courierArrivedPickupAt: T(2) }))).toEqual([]);
    expect(courierActions(order('READY'))).toEqual(['ARRIVED_PICKUP', 'PICK_UP']);
    expect(courierActions(order('READY', { courierArrivedPickupAt: T(2) }))).toEqual(['PICK_UP']);
    expect(courierActions(order('PICKED_UP'))).toEqual(['ARRIVED_DROP', 'DELIVER']);
    expect(courierActions(order('PICKED_UP', { courierArrivedDropAt: T(3) }))).toEqual(['DELIVER']);
    expect(courierActions(order('DELIVERED'))).toEqual([]);
    expect(courierActions(order('CANCELLED_BY_ADMIN'))).toEqual([]);
  });

  it('timeline kurir dengan tempat; batal → langkah yang terjadi + CANCELLED', () => {
    const done = courierTimeline(order('DELIVERED', { pickedUpAt: T(2), deliveredAt: T(3) }));
    expect(done).toEqual([
      { step: 'ASSIGNED', label: 'Order diterima', at: T(1), place: null },
      { step: 'PICKED_UP', label: 'Diambil', at: T(2), place: 'Bakmi Jaya' },
      { step: 'IN_TRANSIT', label: 'Dalam perjalanan', at: T(2), place: 'Jl. Melati No. 12' },
      { step: 'DELIVERED', label: 'Diserahkan', at: T(3), place: 'Jl. Melati No. 12' },
    ]);
    const cancelled = courierTimeline(order('CANCELLED_BY_ADMIN', { cancelledAt: T(2) }));
    expect(cancelled.map((s) => s.step)).toEqual(['ASSIGNED', 'CANCELLED']);
    expect(cancelled[1]).toMatchObject({ label: 'Dibatalkan admin', at: T(2), place: null });
  });

  it('siapa yang membatalkan', () => {
    expect(orderCancelledBy('CANCELLED_BY_CUSTOMER')).toBe('CUSTOMER');
    expect(orderCancelledBy('REJECTED')).toBe('MERCHANT');
    expect(orderCancelledBy('CANCELLED_BY_ADMIN')).toBe('ADMIN');
    expect(orderCancelledBy('AUTO_CANCELLED')).toBe('SYSTEM');
  });
});
