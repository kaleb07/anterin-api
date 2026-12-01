import { Logger } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { Queue } from 'bullmq';
import { JOB_STATUS_EVENT } from '@/common/events/job-events';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Order } from '@/infrastructure/prisma/generated/client';
import type { AddressesService } from '@/modules/addresses/addresses.service';
import type { LedgerService } from '@/modules/ledger/ledger.service';
import type { NotificationsService } from '@/modules/notifications/notifications.service';
import type { QuoteService } from '@/modules/pricing/quote.service';
import type { PromoRedemptionsService } from '@/modules/promos/promo-redemptions.service';
import type { SettingsService } from '@/modules/settings/settings.service';
import type { ShopsService } from '@/modules/shops/shops.service';
import type { UploadsService } from '@/modules/uploads/uploads.service';
import type { UsersService } from '@/modules/users/users.service';
import { AUTO_ACCEPT_NOTE, type OrderJob, OrdersService } from '../orders.service';

const ORDER = { id: 'o1', shopId: 'shop1' };

function setup(cfg: { ownerId: string; prepMinutes: number } | null | Error) {
  const order = {
    id: 'o1',
    code: 'ANT-1',
    shopId: 'shop1',
    customerId: 'cust1',
    courierId: null,
    status: 'PENDING_MERCHANT',
  } as unknown as Order;
  const updateMany = jest.fn(() => Promise.resolve({ count: 1 }));
  const eventCreate = jest.fn(() => Promise.resolve({}));
  const tx = {
    order: {
      updateMany,
      findUniqueOrThrow: jest.fn(() => Promise.resolve({ ...order, status: 'ACCEPTED' })),
    },
    orderEvent: { create: eventCreate },
  };
  const findFirst = jest.fn(() => Promise.resolve(order));
  const prisma = {
    order: { findFirst },
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  } as unknown as PrismaService;
  const shops = {
    autoAcceptConfig: jest.fn(() =>
      cfg instanceof Error ? Promise.reject(cfg) : Promise.resolve(cfg),
    ),
  } as unknown as ShopsService;
  const remove = jest.fn(() => Promise.resolve(1));
  const emit = jest.fn().mockResolvedValue([]);
  const svc = new OrdersService(
    prisma,
    {} as LedgerService,
    {} as QuoteService,
    shops,
    {} as AddressesService,
    {} as UsersService,
    {} as PromoRedemptionsService,
    {} as SettingsService,
    { remove } as unknown as Queue<OrderJob>,
    { emitAsync: emit } as unknown as EventEmitter2,
    {} as NotificationsService,
    {} as UploadsService,
  );
  return { svc, findFirst, updateMany, eventCreate, remove, emit };
}

describe('OrdersService.tryAutoAccept (pengaturan "terima otomatis")', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  it('jalur yang sama dengan "Terima pesanan": state machine, siap dalam bawaan, jejak, event, hapus job batal', async () => {
    const t = setup({ ownerId: 'owner1', prepMinutes: 20 });
    const res = await t.svc.tryAutoAccept(ORDER);
    expect(res?.status).toBe('ACCEPTED');
    expect(t.findFirst).toHaveBeenCalledWith({
      where: { AND: [{ shopId: 'shop1' }, { id: 'o1' }] },
    });
    expect(t.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', status: 'PENDING_MERCHANT' },
      data: expect.objectContaining({ prepMinutes: 20, status: 'ACCEPTED' }),
    });
    expect(t.eventCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: 'owner1',
        actorRole: 'MERCHANT',
        toStatus: 'ACCEPTED',
        note: AUTO_ACCEPT_NOTE,
      }),
    });
    expect(t.remove).toHaveBeenCalledWith('order-auto-cancel-o1');
    expect(t.emit).toHaveBeenCalledWith(
      JOB_STATUS_EVENT,
      expect.objectContaining({ status: 'ACCEPTED', prevStatus: 'PENDING_MERCHANT' }),
    );
  });

  it('pengaturan nonaktif / warung penuh → tidak diterima', async () => {
    const t = setup(null);
    expect(await t.svc.tryAutoAccept(ORDER)).toBeNull();
    expect(t.updateMany).not.toHaveBeenCalled();
  });

  it('gagal (mis. keduluan / DB) → null, tidak melempar (pesanan tetap PENDING_MERCHANT)', async () => {
    const t = setup(new Error('db down'));
    await expect(t.svc.tryAutoAccept(ORDER)).resolves.toBeNull();

    const raced = setup({ ownerId: 'owner1', prepMinutes: 15 });
    raced.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(raced.svc.tryAutoAccept(ORDER)).resolves.toBeNull();
    expect(raced.emit).not.toHaveBeenCalled();
  });
});
