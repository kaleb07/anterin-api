import { NotFoundException } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { AppException } from '@/common/exceptions/app.exception';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { ChatThread } from '@/infrastructure/prisma/generated/client';
import type { RealtimeService } from '@/infrastructure/realtime/realtime.service';
import type { OrdersQueryService } from '@/modules/orders/orders-query.service';
import type { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
import type { ShopsService } from '@/modules/shops/shops.service';
import type { UsersService } from '@/modules/users/users.service';
import { ChatService, channelPair } from '../chat.service';

const CUSTOMER = 'cust1';
const MERCHANT = 'owner1';
const COURIER = 'kurir1';
const NEW_COURIER = 'kurir2';
const ORDER = 'order1';

const errorOf = async (p: Promise<unknown>) => p.then(() => null).catch((e: unknown) => e);

function thread(over: Partial<ChatThread> = {}): ChatThread {
  return {
    id: 'th1',
    jobType: 'FOOD',
    jobId: ORDER,
    jobCode: 'ANT-1',
    channel: 'COURIER_MERCHANT',
    customerId: MERCHANT,
    partnerId: COURIER,
    lastMessageAt: null,
    lastMessagePreview: null,
    closedAt: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    ...over,
  };
}

function setup(order: { courierId: string | null; status?: string }) {
  const stored: ChatThread[] = [];
  const upsert = jest.fn(
    (args: { create: Omit<ChatThread, 'id' | 'createdAt'>; update: Partial<ChatThread> }) => {
      const t = stored[0] ?? thread({ ...args.create });
      Object.assign(t, args.update);
      stored[0] = t;
      return Promise.resolve(t);
    },
  );
  const findFirst = jest.fn(() => Promise.resolve(stored[0] ?? null));
  const findMany = jest.fn(() => Promise.resolve(stored));
  const update = jest.fn((args: { data: Partial<ChatThread> }) => {
    Object.assign(stored[0], args.data);
    return Promise.resolve(stored[0]);
  });
  const prisma = {
    chatThread: { upsert, findFirst, findMany, update },
    chatMessage: { findMany: jest.fn(() => Promise.resolve([])) },
    $queryRaw: jest.fn(() => Promise.resolve([])),
  } as unknown as PrismaService;
  const toUser = jest.fn();
  const realtime = { toUser } as unknown as RealtimeService;
  const orders = {
    getById: jest.fn(() =>
      Promise.resolve({
        id: ORDER,
        code: 'ANT-1',
        customerId: CUSTOMER,
        courierId: order.courierId,
        shopId: 'shop1',
        shopName: 'Bakmi Jaya',
        status: order.status ?? 'COOKING',
      }),
    ),
  } as unknown as OrdersQueryService;
  const shops = {
    pickupInfo: jest.fn(() => Promise.resolve({ ownerId: MERCHANT, name: 'Bakmi Jaya' })),
  } as unknown as ShopsService;
  const users = {
    findById: jest.fn((id: string) => Promise.resolve({ id, name: 'Andi Pratama' })),
    avatarUrls: jest.fn(() => Promise.resolve(new Map<string, string>())),
  } as unknown as UsersService;
  const svc = new ChatService(
    prisma,
    {} as Redis,
    realtime,
    orders,
    {} as ParcelsQueryService,
    shops,
    users,
  );
  return { svc, stored, upsert, toUser, orderState: order };
}

describe('channelPair', () => {
  const p = { customerId: CUSTOMER, courierId: COURIER, merchantId: MERCHANT };
  it('kolom customerId/partnerId per kanal', () => {
    expect(channelPair('CUSTOMER_COURIER', p)).toEqual([CUSTOMER, COURIER]);
    expect(channelPair('CUSTOMER_MERCHANT', p)).toEqual([CUSTOMER, MERCHANT]);
    expect(channelPair('COURIER_MERCHANT', p)).toEqual([MERCHANT, COURIER]);
  });
});

describe('ChatService – kanal kurir ↔ warung', () => {
  it('warung membuka chat: dibuat dengan customerId = pemilik warung, partnerId = kurir', async () => {
    const t = setup({ courierId: COURIER });
    const res = await t.svc.open(MERCHANT, 'FOOD', ORDER, 'COURIER_MERCHANT');
    expect(t.upsert.mock.calls[0][0].create).toMatchObject({
      channel: 'COURIER_MERCHANT',
      customerId: MERCHANT,
      partnerId: COURIER,
    });
    expect(res.counterpart).toEqual({
      id: COURIER,
      name: 'Andi P.',
      role: 'COURIER',
      avatarUrl: null,
    });
  });

  it('kurir melihat lawan bicara = warung (nama warung)', async () => {
    const t = setup({ courierId: COURIER });
    const res = await t.svc.open(COURIER, 'FOOD', ORDER, 'COURIER_MERCHANT');
    expect(res.counterpart).toEqual({
      id: MERCHANT,
      name: 'Bakmi Jaya',
      role: 'MERCHANT',
      avatarUrl: null,
    });
  });

  it('pelanggan / kurir lain → 404', async () => {
    const t = setup({ courierId: COURIER });
    for (const who of [CUSTOMER, NEW_COURIER]) {
      expect(await errorOf(t.svc.open(who, 'FOOD', ORDER, 'COURIER_MERCHANT'))).toBeInstanceOf(
        NotFoundException,
      );
    }
  });

  it('kurir belum ditugaskan → 409 CHAT_UNAVAILABLE untuk warung', async () => {
    const t = setup({ courierId: null });
    const err = await errorOf(t.svc.open(MERCHANT, 'FOOD', ORDER, 'COURIER_MERCHANT'));
    expect((err as AppException).code).toBe('CHAT_UNAVAILABLE');
  });

  it('kiriman barang tidak punya kanal warung → 409 CHAT_UNAVAILABLE', async () => {
    const t = setup({ courierId: COURIER });
    const parcels = {
      byIds: jest.fn(() =>
        Promise.resolve([
          { code: 'KRM-1', senderId: CUSTOMER, courierId: COURIER, status: 'IN_TRANSIT' },
        ]),
      ),
    };
    Object.assign(t.svc as unknown as { parcels: unknown }, { parcels });
    const err = await errorOf(t.svc.open(COURIER, 'PARCEL', 'p1', 'COURIER_MERCHANT'));
    expect((err as AppException).code).toBe('CHAT_UNAVAILABLE');
  });

  it('kurir diganti: thread pindah ke kurir baru, kurir lama dapat chat:closed & kehilangan akses', async () => {
    const t = setup({ courierId: COURIER });
    await t.svc.open(MERCHANT, 'FOOD', ORDER, 'COURIER_MERCHANT');
    t.orderState.courierId = NEW_COURIER;
    await t.svc.onJobStatus({
      type: 'FOOD',
      id: ORDER,
      code: 'ANT-1',
      status: 'COOKING',
      prevStatus: 'COOKING',
      courierId: NEW_COURIER,
      customerId: CUSTOMER,
      courierAssigned: true,
      at: new Date(),
    });
    expect(t.stored[0].partnerId).toBe(NEW_COURIER);
    expect(t.toUser).toHaveBeenCalledWith(COURIER, 'chat:closed', { threadId: 'th1' });
  });

  it('akses pesan ditolak bila kurir di thread bukan lagi kurir pesanan (sebelum dipindah)', async () => {
    const t = setup({ courierId: NEW_COURIER });
    t.stored.push(thread({ partnerId: COURIER }));
    expect(await errorOf(t.svc.messages(COURIER, 'th1', { limit: 50 }))).toBeInstanceOf(
      NotFoundException,
    );
    // Warung tetap bisa membaca.
    await expect(t.svc.messages(MERCHANT, 'th1', { limit: 50 })).resolves.toEqual([]);
  });

  it('kurir baru membuka chat yang masih terikat kurir lama → partnerId diperbarui', async () => {
    const t = setup({ courierId: NEW_COURIER });
    t.stored.push(thread({ partnerId: COURIER }));
    await t.svc.open(NEW_COURIER, 'FOOD', ORDER, 'COURIER_MERCHANT');
    expect(t.upsert.mock.calls[0][0].update).toEqual({ partnerId: NEW_COURIER });
    expect(t.stored[0].partnerId).toBe(NEW_COURIER);
  });

  it('kanal pelanggan↔warung tidak ikut dipindah (update kosong)', async () => {
    const t = setup({ courierId: COURIER });
    await t.svc.open(CUSTOMER, 'FOOD', ORDER, 'CUSTOMER_MERCHANT');
    expect(t.upsert.mock.calls[0][0].update).toEqual({});
  });

  it('kanal pelanggan↔kurir mengikuti kurir yang sedang ditugaskan', async () => {
    const t = setup({ courierId: COURIER });
    await t.svc.open(CUSTOMER, 'FOOD', ORDER, 'CUSTOMER_COURIER');
    expect(t.upsert.mock.calls[0][0].update).toEqual({ partnerId: COURIER });
  });
});

describe('ChatService – kurir dilepas admin ("Ganti kurir")', () => {
  const unassigned = {
    type: 'FOOD' as const,
    id: ORDER,
    code: 'ANT-1',
    status: 'COOKING',
    prevStatus: 'COOKING',
    courierId: null,
    customerId: CUSTOMER,
    courierAssigned: false,
    courierUnassigned: { courierId: COURIER, stage: 'TO_PICKUP' as const, note: null },
    at: new Date(),
  };

  it('kurir lama menerima chat:closed dan kehilangan akses kanal pelanggan↔kurir', async () => {
    const t = setup({ courierId: null });
    t.stored.push(
      thread({ channel: 'CUSTOMER_COURIER', customerId: CUSTOMER, partnerId: COURIER }),
    );
    await t.svc.onJobStatus(unassigned);
    expect(t.toUser).toHaveBeenCalledWith(COURIER, 'chat:closed', { threadId: 'th1' });
    expect(await errorOf(t.svc.messages(COURIER, 'th1', { limit: 50 }))).toBeInstanceOf(
      NotFoundException,
    );
    // Pelanggan tetap bisa membaca riwayat.
    await expect(t.svc.messages(CUSTOMER, 'th1', { limit: 50 })).resolves.toEqual([]);
  });

  it('pelanggan mengirim pesan saat kurir belum diganti → 409 CHAT_UNAVAILABLE', async () => {
    const t = setup({ courierId: null });
    t.stored.push(
      thread({ channel: 'CUSTOMER_COURIER', customerId: CUSTOMER, partnerId: COURIER }),
    );
    const err = await errorOf(
      t.svc.send({ id: CUSTOMER, role: 'CUSTOMER' }, 'th1', 'Halo, kurirnya siapa?'),
    );
    expect((err as AppException).code).toBe('CHAT_UNAVAILABLE');
  });

  it('kurir baru ditugaskan → kanal pelanggan↔kurir dipindah ke kurir baru', async () => {
    const t = setup({ courierId: NEW_COURIER });
    t.stored.push(
      thread({ channel: 'CUSTOMER_COURIER', customerId: CUSTOMER, partnerId: COURIER }),
    );
    await t.svc.onJobStatus({
      ...unassigned,
      courierId: NEW_COURIER,
      courierAssigned: true,
      courierUnassigned: undefined,
    });
    expect(t.stored[0].partnerId).toBe(NEW_COURIER);
  });
});
