import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { Queue } from 'bullmq';
import { JOB_STATUS_EVENT } from '@/common/events/job-events';
import { AppException } from '@/common/exceptions/app.exception';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Order } from '@/infrastructure/prisma/generated/client';
import type { OrderStatus } from '@/infrastructure/prisma/generated/enums';
import type { AddressesService } from '@/modules/addresses/addresses.service';
import type { LedgerService } from '@/modules/ledger/ledger.service';
import type { NotificationsService } from '@/modules/notifications/notifications.service';
import type { QuoteService } from '@/modules/pricing/quote.service';
import type { PromoRedemptionsService } from '@/modules/promos/promo-redemptions.service';
import type { SettingsService } from '@/modules/settings/settings.service';
import type { ShopsService } from '@/modules/shops/shops.service';
import type { UploadsService } from '@/modules/uploads/uploads.service';
import type { UsersService } from '@/modules/users/users.service';
import { type ActorRef, type OrderJob, OrdersService } from '../orders.service';

const COURIER: ActorRef = { role: 'COURIER', userId: 'kurir1', scope: { courierId: 'kurir1' } };
const ASSET = { id: 'asset1', publicId: 'antarin/x/proof', purpose: 'PICKUP_PROOF' };

function setup(status: OrderStatus, items = ['i1', 'i2']) {
  const order = {
    id: 'o1',
    code: 'ANT-7',
    shopId: 'shop1',
    customerId: 'cust1',
    courierId: 'kurir1',
    status,
  } as unknown as Order;
  const txUpdateMany = jest.fn(() => Promise.resolve({ count: 1 }));
  const tx = {
    order: {
      updateMany: txUpdateMany,
      findUniqueOrThrow: jest.fn(() => Promise.resolve({ ...order, status: 'PICKED_UP' })),
    },
    orderEvent: { create: jest.fn(() => Promise.resolve({})) },
  };
  const updateMany = jest.fn(() => Promise.resolve({ count: 1 }));
  const prisma = {
    order: { findFirst: jest.fn(() => Promise.resolve(order)), updateMany },
    orderItem: { findMany: jest.fn(() => Promise.resolve(items.map((id) => ({ id })))) },
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  } as unknown as PrismaService;
  const uploads = {
    verify: jest.fn(() => Promise.resolve({ asset: ASSET, resource: { format: 'jpg' } })),
    markAttached: jest.fn(() => Promise.resolve(ASSET)),
  };
  const emit = jest.fn().mockResolvedValue([]);
  const svc = new OrdersService(
    prisma,
    {} as LedgerService,
    {} as QuoteService,
    {} as ShopsService,
    {} as AddressesService,
    {} as UsersService,
    {} as PromoRedemptionsService,
    {} as SettingsService,
    { remove: jest.fn() } as unknown as Queue<OrderJob>,
    { emitAsync: emit } as unknown as EventEmitter2,
    {} as NotificationsService,
    uploads as unknown as UploadsService,
  );
  return { svc, prisma, tx, txUpdateMany, updateMany, uploads, emit };
}

async function errorOf(p: Promise<unknown>): Promise<{ status: number; body: unknown }> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppException) return { status: e.getStatus(), body: e.getResponse() };
    throw e;
  }
  throw new Error('tidak melempar');
}

describe('OrdersService — tahap kurir (K02)', () => {
  it('ambil pesanan: READY → PICKED_UP lewat state machine yang sama (jejak, event), bukti dilampirkan', async () => {
    const t = setup('READY');
    await t.svc.courierPickUp(COURIER, 'o1', 'antarin/x/proof', ['i2', 'i1']);
    expect(t.uploads.verify).toHaveBeenCalledWith('kurir1', 'PICKUP_PROOF', 'antarin/x/proof');
    expect(t.txUpdateMany).toHaveBeenCalledWith({
      where: { id: 'o1', status: 'READY' },
      data: expect.objectContaining({
        status: 'PICKED_UP',
        pickedItemsChecked: true,
        pickupProofAssetId: 'asset1',
        pickedUpAt: expect.any(Date),
      }),
    });
    expect(t.tx.orderEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        fromStatus: 'READY',
        toStatus: 'PICKED_UP',
        actorRole: 'COURIER',
      }),
    });
    expect(t.uploads.markAttached).toHaveBeenCalledWith(ASSET, { format: 'jpg' }, t.tx);
    expect(t.emit).toHaveBeenCalledWith(
      JOB_STATUS_EVENT,
      expect.objectContaining({ status: 'PICKED_UP', prevStatus: 'READY', courierId: 'kurir1' }),
    );
  });

  it('ambil sebelum warung menandai siap → 409 ORDER_INVALID_TRANSITION {status}, unggahan tidak disentuh', async () => {
    for (const s of ['COOKING', 'PICKED_UP', 'CANCELLED_BY_ADMIN'] as const) {
      const t = setup(s);
      const e = await errorOf(t.svc.courierPickUp(COURIER, 'o1', 'p', ['i1', 'i2']));
      expect(e).toEqual({
        status: 409,
        body: expect.objectContaining({
          code: 'ORDER_INVALID_TRANSITION',
          details: { status: s },
        }),
      });
      expect(t.uploads.verify).not.toHaveBeenCalled();
    }
  });

  it('item yang dicek harus tepat semua item aktif → 400 VALIDATION_ERROR checkedItemIds', async () => {
    for (const checked of [['i1'], ['i1', 'i2', 'i3'], ['i1', 'i1'], []]) {
      const t = setup('READY');
      const e = await errorOf(t.svc.courierPickUp(COURIER, 'o1', 'p', checked));
      expect(e).toEqual({
        status: 400,
        body: expect.objectContaining({
          code: 'VALIDATION_ERROR',
          details: [
            { field: 'checkedItemIds', messages: ['Cek semua item sebelum mengambil pesanan.'] },
          ],
        }),
      });
      expect(t.uploads.verify).not.toHaveBeenCalled();
      expect(t.txUpdateMany).not.toHaveBeenCalled();
    }
  });

  it('tiba di warung: idempoten (sudah tercatat → tetap 204), status salah → 409', async () => {
    const t = setup('COOKING');
    await t.svc.courierArrivedPickup(COURIER, 'o1');
    expect(t.updateMany).toHaveBeenCalledWith({
      where: {
        AND: [
          { courierId: 'kurir1' },
          {
            id: 'o1',
            status: { in: ['ACCEPTED', 'COOKING', 'READY'] },
            courierArrivedPickupAt: null,
          },
        ],
      },
      data: { courierArrivedPickupAt: expect.any(Date) },
    });
    t.updateMany.mockResolvedValueOnce({ count: 0 }); // sudah tercatat sebelumnya
    await expect(t.svc.courierArrivedPickup(COURIER, 'o1')).resolves.toBeUndefined();

    const late = setup('PICKED_UP');
    late.updateMany.mockResolvedValueOnce({ count: 0 });
    expect((await errorOf(late.svc.courierArrivedPickup(COURIER, 'o1'))).status).toBe(409);
  });

  it('tiba di tujuan hanya saat PICKED_UP', async () => {
    const t = setup('READY');
    t.updateMany.mockResolvedValueOnce({ count: 0 });
    const e = await errorOf(t.svc.courierArrivedDrop(COURIER, 'o1'));
    expect(e.body).toMatchObject({
      code: 'ORDER_INVALID_TRANSITION',
      details: { status: 'READY' },
    });
  });

  it('serahkan dengan foto bukti (DELIVERY_PROOF) opsional; tanpa foto tetap jalan seperti dulu', async () => {
    const t = setup('PICKED_UP');
    t.tx.order.findUniqueOrThrow.mockResolvedValue({ status: 'DELIVERED' } as never);
    // settle() butuh ledger/shops; cukup pastikan verifikasi & data sebelum settle.
    (t.svc as unknown as { settle: () => Promise<void> }).settle = jest.fn(() => Promise.resolve());
    await t.svc.deliver(COURIER, 'o1', 'antarin/x/handover');
    expect(t.uploads.verify).toHaveBeenCalledWith('kurir1', 'DELIVERY_PROOF', 'antarin/x/handover');
    expect(t.txUpdateMany).toHaveBeenCalledWith({
      where: { id: 'o1', status: 'PICKED_UP' },
      data: expect.objectContaining({ status: 'DELIVERED', deliveryProofAssetId: 'asset1' }),
    });

    const plain = setup('PICKED_UP');
    (plain.svc as unknown as { settle: () => Promise<void> }).settle = jest.fn(() =>
      Promise.resolve(),
    );
    await plain.svc.deliver(COURIER, 'o1');
    expect(plain.uploads.verify).not.toHaveBeenCalled();
    expect(plain.txUpdateMany).toHaveBeenCalledWith({
      where: { id: 'o1', status: 'PICKED_UP' },
      data: expect.not.objectContaining({ deliveryProofAssetId: expect.anything() }),
    });

    const cancelled = setup('CANCELLED_BY_ADMIN');
    expect((await errorOf(cancelled.svc.deliver(COURIER, 'o1', 'p'))).status).toBe(409);
    expect(cancelled.uploads.verify).not.toHaveBeenCalled();
  });
});
