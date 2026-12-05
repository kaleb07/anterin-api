import type { Order, OrderItem } from '@/infrastructure/prisma/generated/client';
import { baseResponse, itemResponse } from '../order-presenter';

const item = (id: string, over: Partial<OrderItem> = {}): OrderItem => ({
  id,
  orderId: 'o1',
  menuItemId: `m-${id}`,
  name: `Menu ${id}`,
  qty: 1,
  unitPrice: 10_000,
  effectiveUnitPrice: 10_000,
  specialPromoId: null,
  lineTotal: 10_000,
  note: null,
  removedAt: null,
  ...over,
});

describe('order presenter – foto menu di item pesanan', () => {
  it('itemResponse tanpa foto → photoUrl null', () => {
    expect(itemResponse(item('a')).photoUrl).toBeNull();
  });

  it('baseResponse memakai photoOf per item (null bila menu tanpa foto)', () => {
    const order = {
      id: 'o1',
      code: 'AF-1',
      status: 'DELIVERED',
      items: [item('a'), item('b')],
    } as unknown as Order & { items: OrderItem[] };
    const photos: Record<string, string | null> = { a: 'https://cdn/a.jpg', b: null };
    const res = baseResponse(order, 'CUSTOMER', (i) => photos[i.id] ?? null);
    expect(res.items.map((i) => i.photoUrl)).toEqual(['https://cdn/a.jpg', null]);
  });

  it('tanpa photoOf → semua photoUrl null (kompatibel dengan pemanggil lama)', () => {
    const order = {
      id: 'o1',
      code: 'AF-1',
      status: 'DELIVERED',
      items: [item('a')],
    } as unknown as Order & { items: OrderItem[] };
    expect(baseResponse(order, 'MERCHANT').items[0]?.photoUrl).toBeNull();
  });
});
