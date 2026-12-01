import type { JobStatusEvent } from '@/common/events/job-events';
import type { OrdersQueryService } from '@/modules/orders/orders-query.service';
import type { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
import type { ShopsService } from '@/modules/shops/shops.service';
import type { UsersService } from '@/modules/users/users.service';
import { JobNotificationsListener } from '../job-notifications.listener';
import type { NotificationsService } from '../notifications.service';

const AT = new Date('2026-12-02T05:00:00Z');

function setup() {
  const notify = jest.fn().mockResolvedValue({});
  const orders = {
    getById: jest.fn().mockResolvedValue({
      id: 'o1',
      code: 'ANT-7',
      shopId: 'shop1',
      shopName: 'Bakmi Jaya',
      customerId: 'cust1',
    }),
  };
  const shops = { pickupInfo: jest.fn().mockResolvedValue({ ownerId: 'm1' }) };
  const listener = new JobNotificationsListener(
    { notify } as unknown as NotificationsService,
    orders as unknown as OrdersQueryService,
    {} as ParcelsQueryService,
    shops as unknown as ShopsService,
    {} as UsersService,
  );
  return { listener, notify };
}

function unassigned(type: 'FOOD' | 'PARCEL', status: string, prev: string): JobStatusEvent {
  return {
    type,
    id: type === 'FOOD' ? 'o1' : 'p1',
    code: type === 'FOOD' ? 'ANT-7' : 'ANT-8',
    status,
    prevStatus: prev,
    courierId: null,
    customerId: 'cust1',
    courierAssigned: false,
    courierUnassigned: { courierId: 'kurir1', stage: 'TO_PICKUP', note: null },
    at: AT,
  };
}

describe('JobNotificationsListener – "Ganti kurir" (admin)', () => {
  it('makanan: kurir lama, pelanggan, dan warung diberi tahu', async () => {
    const t = setup();
    await t.listener.onJobStatus(unassigned('FOOD', 'COOKING', 'COOKING'));
    const calls = t.notify.mock.calls as [string, { type: string; category: string }][];
    expect(calls.map(([userId, n]) => [userId, n.type])).toEqual([
      ['kurir1', 'job.reassigned'],
      ['cust1', 'order.courier_reassigning'],
      ['m1', 'order.courier_reassigning'],
    ]);
    expect(calls[0][1]).toMatchObject({
      category: 'ORDER',
      title: 'Order dialihkan admin',
      data: { type: 'FOOD', id: 'o1', code: 'ANT-7', status: 'COOKING' },
    });
  });

  it('kiriman: kurir lama & pengirim diberi tahu', async () => {
    const t = setup();
    await t.listener.onJobStatus(unassigned('PARCEL', 'SEARCHING_COURIER', 'ASSIGNED'));
    const calls = t.notify.mock.calls as [string, { type: string }][];
    expect(calls.map(([userId, n]) => [userId, n.type])).toEqual([
      ['kurir1', 'job.reassigned'],
      ['cust1', 'parcel.courier_reassigning'],
    ]);
  });
});
