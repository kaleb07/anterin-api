import type { Queue } from 'bullmq';
import { AppException } from '@/common/exceptions/app.exception';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { RealtimeService } from '@/infrastructure/realtime/realtime.service';
import type { WorkAreasService } from '@/modules/couriers/work-areas.service';
import type { OrdersQueryService } from '@/modules/orders/orders-query.service';
import type { OrdersService } from '@/modules/orders/orders.service';
import type { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
import type { ParcelsService } from '@/modules/parcels/parcels.service';
import type { SettingsService } from '@/modules/settings/settings.service';
import type { ShopsService } from '@/modules/shops/shops.service';
import type { CourierPresenceService } from '@/modules/tracking/courier-presence.service';
import { type DispatchJobData, DispatchService } from '../dispatch.service';

const NOW = new Date('2026-12-02T05:00:00Z');
const OFFER = {
  id: 'offer1',
  jobType: 'FOOD',
  jobId: 'o1',
  jobCode: 'ANT-5',
  courierId: 'k1',
  status: 'OFFERED',
  radiusKm: 2,
  distanceMeters: 800,
  offeredAt: NOW,
  expiresAt: new Date(NOW.getTime() + 20_000),
  respondedAt: null,
};

function setup(online = true) {
  const prisma = {
    dispatchOffer: {
      findFirst: jest.fn().mockResolvedValue(OFFER),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const presence = { isOnline: jest.fn().mockResolvedValue(online) };
  const orders = { assignCourier: jest.fn().mockResolvedValue({}) };
  const ordersQuery = {
    getById: jest.fn().mockResolvedValue({
      id: 'o1',
      code: 'ANT-5',
      status: 'COOKING',
      courierId: null,
      shopId: 'shop1',
      shopName: 'Bakmi Jaya',
      deliveryLat: -6.88,
      deliveryLng: 107.61,
      deliveryAddress: 'Jl. Melati No. 12, Sukajadi',
      courierEarning: 5_400,
      distanceMeters: 2_100,
      travelMinutes: 8,
      items: [
        { name: 'Bakmi ayam', qty: 2, removedAt: null },
        { name: 'Pangsit goreng', qty: 1, removedAt: NOW },
        { name: 'Es teh', qty: 1, removedAt: null },
      ],
    }),
  };
  const parcelsQuery = {
    byIds: jest.fn().mockResolvedValue([
      {
        id: 'p1',
        code: 'ANT-6',
        status: 'SEARCHING_COURIER',
        courierId: null,
        searchDeadline: new Date(NOW.getTime() + 600_000),
        pickupLat: -6.89,
        pickupLng: 107.6,
        senderName: 'Sinta Rahma',
        pickupAddress: 'Jl. Ganesha No. 10',
        dropLat: -6.875,
        dropLng: 107.625,
        dropAddress: 'Jl. Dago No. 1',
        courierEarning: 16_200,
        distanceMeters: 3_000,
        travelMinutes: 10,
        size: 'MEDIUM',
        weightGrams: 2_000,
        goodsType: 'DOCUMENT',
      },
    ]),
  };
  const shops = {
    pickupInfo: jest.fn().mockResolvedValue({
      ownerId: 'm1',
      name: 'Bakmi Jaya',
      address: 'Jl. Dipatiukur No. 12',
      phone: null,
      location: { lat: -6.89, lng: 107.62 },
    }),
  };
  const svc = new DispatchService(
    prisma as unknown as PrismaService,
    presence as unknown as CourierPresenceService,
    { toUser: jest.fn() } as unknown as RealtimeService,
    {} as WorkAreasService,
    orders as unknown as OrdersService,
    ordersQuery as unknown as OrdersQueryService,
    {} as ParcelsService,
    parcelsQuery as unknown as ParcelsQueryService,
    shops as unknown as ShopsService,
    {} as SettingsService,
    { add: jest.fn() } as unknown as Queue<DispatchJobData>,
  );
  return { svc, prisma, orders };
}

describe('DispatchService', () => {
  it('terima tawaran saat offline (mis. offline otomatis) → 409 COURIER_OFFLINE, tawaran tidak diklaim', async () => {
    const t = setup(false);
    const err = await t.svc.accept('k1', 'offer1', NOW).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppException);
    expect((err as AppException).getStatus()).toBe(409);
    expect((err as AppException).code).toBe('COURIER_OFFLINE');
    expect(t.prisma.dispatchOffer.updateMany).not.toHaveBeenCalled();
    expect(t.orders.assignCourier).not.toHaveBeenCalled();

    const ok = setup(true);
    await expect(ok.svc.accept('k1', 'offer1', NOW)).resolves.toEqual({
      type: 'FOOD',
      id: 'o1',
      code: 'ANT-5',
    });
  });

  it('kartu tawaran makanan: lokasi jemput/antar + menu yang tidak dihapus (tanpa `parcel`)', async () => {
    const offer = await setup().svc.current('k1', NOW);
    expect(offer).toMatchObject({
      type: 'FOOD',
      pickup: {
        name: 'Bakmi Jaya',
        distanceMeters: 800,
        location: { lat: -6.89, lng: 107.62 },
      },
      drop: { distanceMeters: 2_100, location: { lat: -6.88, lng: 107.61 } },
      itemCount: 3,
      items: [
        { name: 'Bakmi ayam', qty: 2 },
        { name: 'Es teh', qty: 1 },
      ],
      earning: 5_400,
    });
    expect(offer).not.toHaveProperty('parcel');
  });

  it('kartu tawaran kiriman: ukuran, berat, isi paket (tanpa `items`)', async () => {
    const t = setup();
    t.prisma.dispatchOffer.findFirst.mockResolvedValue({
      ...OFFER,
      jobType: 'PARCEL',
      jobId: 'p1',
    });
    const offer = await t.svc.current('k1', NOW);
    expect(offer).toMatchObject({
      type: 'PARCEL',
      pickup: { location: { lat: -6.89, lng: 107.6 } },
      drop: { location: { lat: -6.875, lng: 107.625 } },
      itemCount: null,
      parcel: { size: 'MEDIUM', sizeLabel: 'Sedang', weightKg: 2, goodsType: 'DOCUMENT' },
    });
    expect(offer).not.toHaveProperty('items');
  });
});
