import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { Queue } from 'bullmq';
import { JOB_STATUS_EVENT } from '@/common/events/job-events';
import { AppException } from '@/common/exceptions/app.exception';
import type { AppConfig } from '@/config/app.config';
import type { AuthConfig } from '@/config/auth.config';
import type { MapsService } from '@/infrastructure/maps/maps.service';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Order, Parcel } from '@/infrastructure/prisma/generated/client';
import type { AddressesService } from '@/modules/addresses/addresses.service';
import type { LedgerService } from '@/modules/ledger/ledger.service';
import type { NotificationsService } from '@/modules/notifications/notifications.service';
import { ParcelsService } from '@/modules/parcels/parcels.service';
import type { QuoteService } from '@/modules/pricing/quote.service';
import type { PromoRedemptionsService } from '@/modules/promos/promo-redemptions.service';
import type { ServiceAreasService } from '@/modules/service-areas/service-areas.service';
import type { SettingsService } from '@/modules/settings/settings.service';
import type { ShopsService } from '@/modules/shops/shops.service';
import type { TicketsService } from '@/modules/tickets/tickets.service';
import type { UploadsService } from '@/modules/uploads/uploads.service';
import type { UsersService } from '@/modules/users/users.service';
import { type OrderJob, OrdersService } from '../orders.service';

const NOW = new Date('2026-12-02T05:00:00Z');

/** Keputusan tiket "Ganti kurir" (A05): pelepasan kurir di modul orders & parcels. */

function orderSetup(status: string, count = 1, arrived: Date | null = null) {
  const order = {
    id: 'o1',
    code: 'ANT-7',
    shopId: 'shop1',
    customerId: 'cust1',
    courierId: 'kurir1',
    courierArrivedPickupAt: arrived,
    status,
  } as unknown as Order;
  const tx = {
    order: {
      findUnique: jest.fn(() => Promise.resolve(order)),
      updateMany: jest.fn(() => Promise.resolve({ count })),
      findUniqueOrThrow: jest.fn(() =>
        Promise.resolve({ ...order, courierId: null, courierArrivedPickupAt: null }),
      ),
    },
    orderEvent: { create: jest.fn(() => Promise.resolve({})) },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  } as unknown as PrismaService;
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
    {} as UploadsService,
  );
  return { svc, tx, emit };
}

function parcelSetup(status: string, count = 1) {
  const parcel = {
    id: 'p1',
    code: 'ANT-8',
    senderId: 'cust1',
    courierId: 'kurir1',
    arrivedAtPickupAt: NOW,
    arrivedAtDropAt: null,
    status,
  } as unknown as Parcel;
  const tx = {
    parcel: {
      findUnique: jest.fn(() => Promise.resolve(parcel)),
      updateMany: jest.fn(() => Promise.resolve({ count })),
      findUniqueOrThrow: jest.fn(() =>
        Promise.resolve({ ...parcel, status: 'SEARCHING_COURIER', courierId: null }),
      ),
    },
    parcelEvent: { create: jest.fn(() => Promise.resolve({})) },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  } as unknown as PrismaService;
  const queue = { add: jest.fn().mockResolvedValue({}), remove: jest.fn().mockResolvedValue(1) };
  const emit = jest.fn().mockResolvedValue([]);
  const settings = { get: jest.fn().mockResolvedValue({ courierSearchMinutes: 10 }) };
  const svc = new ParcelsService(
    prisma,
    {} as LedgerService,
    {} as AddressesService,
    {} as UsersService,
    {} as UploadsService,
    {} as TicketsService,
    {} as MapsService,
    settings as unknown as SettingsService,
    {} as ServiceAreasService,
    {} as AuthConfig,
    {} as AppConfig,
    queue as unknown as Queue<{ parcelId: string }>,
    { emitAsync: emit } as unknown as EventEmitter2,
    { notifyAdmins: jest.fn() } as unknown as NotificationsService,
  );
  return { svc, tx, emit, queue };
}

async function errorOf(p: Promise<unknown>): Promise<AppException> {
  const e = await p.catch((err: unknown) => err);
  if (e instanceof AppException) return e;
  throw new Error('tidak melempar AppException');
}

describe('OrdersService.adminUnassignCourier', () => {
  it.each(['ACCEPTED', 'COOKING', 'READY'])(
    '%s: kurir & waktu tiba dilepas (status tetap), jejak COURIER_UNASSIGNED, event',
    async (status) => {
      const t = orderSetup(status, 1, status === 'READY' ? NOW : null);
      await t.svc.adminUnassignCourier('admin1', 'o1', 'kurir1', 'Maaf ya');
      expect(t.tx.order.updateMany).toHaveBeenCalledWith({
        where: { id: 'o1', courierId: 'kurir1', status: { in: ['ACCEPTED', 'COOKING', 'READY'] } },
        data: { courierId: null, courierAssignedAt: null, courierArrivedPickupAt: null },
      });
      expect(t.tx.orderEvent.create).toHaveBeenCalledWith({
        data: {
          orderId: 'o1',
          fromStatus: status,
          toStatus: status,
          actorId: 'admin1',
          actorRole: 'ADMIN',
          note: 'COURIER_UNASSIGNED:kurir1',
        },
      });
      expect(t.emit).toHaveBeenCalledWith(
        JOB_STATUS_EVENT,
        expect.objectContaining({
          type: 'FOOD',
          id: 'o1',
          status,
          prevStatus: status,
          courierId: null,
          courierAssigned: false,
          courierUnassigned: {
            courierId: 'kurir1',
            stage: status === 'READY' ? 'AT_PICKUP' : 'TO_PICKUP',
            note: 'Maaf ya',
          },
        }),
      );
    },
  );

  it('keduluan (sudah diambil / kurir lain) → 409 ORDER_INVALID_TRANSITION tanpa jejak & event', async () => {
    const t = orderSetup('PICKED_UP', 0);
    const err = await errorOf(t.svc.adminUnassignCourier('admin1', 'o1', 'kurir1'));
    expect(err.getStatus()).toBe(409);
    expect(err.code).toBe('ORDER_INVALID_TRANSITION');
    expect(t.tx.orderEvent.create).not.toHaveBeenCalled();
    expect(t.emit).not.toHaveBeenCalled();
  });
});

describe('ParcelsService.adminUnassignCourier', () => {
  it('ASSIGNED → SEARCHING_COURIER, batas pencarian baru, job kedaluwarsa dijadwal ulang, event', async () => {
    const t = parcelSetup('ASSIGNED');
    await t.svc.adminUnassignCourier('admin1', 'p1', 'kurir1', null, NOW);
    const searchDeadline = new Date(NOW.getTime() + 10 * 60_000);
    expect(t.tx.parcel.updateMany).toHaveBeenCalledWith({
      where: { id: 'p1', courierId: 'kurir1', status: 'ASSIGNED' },
      data: {
        status: 'SEARCHING_COURIER',
        courierId: null,
        assignedAt: null,
        arrivedAtPickupAt: null,
        searchDeadline,
      },
    });
    expect(t.tx.parcelEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        parcelId: 'p1',
        fromStatus: 'ASSIGNED',
        toStatus: 'SEARCHING_COURIER',
        actorRole: 'ADMIN',
        note: 'COURIER_UNASSIGNED:kurir1',
      }),
    });
    expect(t.queue.remove).toHaveBeenCalledWith('parcel-expire-p1');
    expect(t.queue.add).toHaveBeenCalledWith(
      'expire-search',
      { parcelId: 'p1' },
      expect.objectContaining({ jobId: 'parcel-expire-p1' }),
    );
    expect(t.emit).toHaveBeenCalledWith(
      JOB_STATUS_EVENT,
      expect.objectContaining({
        type: 'PARCEL',
        status: 'SEARCHING_COURIER',
        prevStatus: 'ASSIGNED',
        courierId: null,
        courierUnassigned: { courierId: 'kurir1', stage: 'AT_PICKUP', note: null },
      }),
    );
  });

  it('sudah diambil → 409 PARCEL_INVALID_TRANSITION, tidak menjadwal ulang', async () => {
    const t = parcelSetup('PICKED_UP', 0);
    const err = await errorOf(t.svc.adminUnassignCourier('admin1', 'p1', 'kurir1', null, NOW));
    expect(err.getStatus()).toBe(409);
    expect(err.code).toBe('PARCEL_INVALID_TRANSITION');
    expect(t.queue.add).not.toHaveBeenCalled();
    expect(t.emit).not.toHaveBeenCalled();
  });
});
