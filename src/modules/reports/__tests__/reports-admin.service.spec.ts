import { AppException } from '@/common/exceptions/app.exception';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { SupportTicket } from '@/infrastructure/prisma/generated/client';
import type { AuditService } from '@/modules/audit/audit.service';
import type { LedgerService } from '@/modules/ledger/ledger.service';
import type { NotificationsService } from '@/modules/notifications/notifications.service';
import type { OrdersQueryService } from '@/modules/orders/orders-query.service';
import type { OrdersService } from '@/modules/orders/orders.service';
import type { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
import type { ParcelsService } from '@/modules/parcels/parcels.service';
import type { ShopsService } from '@/modules/shops/shops.service';
import type { TicketsService } from '@/modules/tickets/tickets.service';
import type { UploadsService } from '@/modules/uploads/uploads.service';
import type { UsersService } from '@/modules/users/users.service';
import { ReportsService } from '../reports.service';

const NOW = new Date('2026-12-02T05:00:00Z');

function ticket(over: Partial<SupportTicket> = {}): SupportTicket & { photos: [] } {
  return {
    id: 'cticket000000000000000001',
    code: 'KND-1',
    category: 'VEHICLE_PROBLEM',
    priority: 'NORMAL',
    status: 'OPEN',
    title: 'Kendaraan bermasalah',
    description: 'Ban bocor',
    reporterId: 'k1',
    reporterRole: 'COURIER',
    itemIds: [],
    requestedRefund: null,
    resolution: null,
    refundAmount: null,
    refundFundedBy: null,
    platformCovered: null,
    internalNote: null,
    resolutionNote: null,
    subjectType: 'order',
    subjectId: 'o1',
    subjectCode: 'ANT-5',
    slaDueAt: new Date(NOW.getTime() + 4 * 3600_000),
    resolvedAt: null,
    resolvedById: null,
    escalatedAt: null,
    escalationNote: null,
    createdAt: NOW,
    updatedAt: NOW,
    photos: [],
    ...over,
  };
}

function setup(
  t: SupportTicket & { photos: [] },
  order: { status: string; courierId: string | null },
) {
  const supportTicket = {
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    update: jest.fn().mockResolvedValue({}),
  };
  const prisma = {
    supportTicket,
    uploadedAsset: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn({ supportTicket })),
  };
  const tickets = {
    get: jest.fn().mockResolvedValue(t),
    refundedFor: jest.fn().mockResolvedValue(0),
  };
  const audit = { record: jest.fn() };
  const orders = { adminUnassignCourier: jest.fn().mockResolvedValue({}) };
  const parcels = { adminUnassignCourier: jest.fn().mockResolvedValue({}) };
  const ordersQuery = {
    getById: jest.fn().mockResolvedValue({
      id: 'o1',
      code: 'ANT-5',
      status: order.status,
      total: 38_000,
      deliveredAt: null,
      customerId: 'c1',
      courierId: order.courierId,
      shopId: 's1',
      shopName: 'Bakmi Jaya',
      merchantEarning: 28_800,
      courierEarning: 7_200,
      platformEarning: 2_000,
      items: [],
    }),
  };
  const shops = {
    pickupInfo: jest.fn().mockResolvedValue({ ownerId: 'm1', phone: '+62221234567' }),
  };
  const users = {
    findById: jest.fn((id: string) =>
      Promise.resolve({ id, name: `Pengguna ${id}`, phone: `+62812000${id}` }),
    ),
  };
  const svc = new ReportsService(
    prisma as unknown as PrismaService,
    tickets as unknown as TicketsService,
    {} as LedgerService,
    audit as unknown as AuditService,
    { notify: jest.fn(), notifyAdmins: jest.fn() } as unknown as NotificationsService,
    orders as unknown as OrdersService,
    ordersQuery as unknown as OrdersQueryService,
    parcels as unknown as ParcelsService,
    {} as ParcelsQueryService,
    shops as unknown as ShopsService,
    { privateUrl: jest.fn() } as unknown as UploadsService,
    users as unknown as UsersService,
  );
  return { svc, prisma, supportTicket, audit, orders };
}

describe('ReportsService (admin) – eskalasi', () => {
  it('OPEN → IN_PROGRESS, HIGH, SLA 30 menit, audit ticket.escalate; respons detail', async () => {
    const t = setup(ticket(), { status: 'COOKING', courierId: 'k1' });
    const res = await t.svc.escalate('admin1', 'cticket000000000000000001', 'Cek segera', NOW);
    expect(t.supportTicket.updateMany).toHaveBeenCalledWith({
      where: { id: 'cticket000000000000000001', status: { in: ['OPEN', 'IN_PROGRESS'] } },
      data: {
        status: 'IN_PROGRESS',
        priority: 'HIGH',
        slaDueAt: new Date(NOW.getTime() + 30 * 60_000),
        escalatedAt: NOW,
        escalationNote: 'Cek segera',
      },
    });
    expect(t.audit.record.mock.calls[0][0]).toMatchObject({
      action: 'ticket.escalate',
      entityType: 'ticket',
      after: { status: 'IN_PROGRESS', priority: 'HIGH', note: 'Cek segera' },
    });
    expect(res).toHaveProperty('allowedActions');
    expect(res).toHaveProperty('contacts');
  });

  it('RESOLVED → 409 TICKET_INVALID_STATE tanpa menulis', async () => {
    const t = setup(ticket({ status: 'RESOLVED' }), { status: 'DELIVERED', courierId: 'k1' });
    const err = await t.svc.escalate('admin1', 'x', undefined, NOW).catch((e: unknown) => e);
    expect((err as AppException).code).toBe('TICKET_INVALID_STATE');
    expect((err as AppException).getStatus()).toBe(409);
    expect(t.supportTicket.updateMany).not.toHaveBeenCalled();
  });

  it('balapan (keburu RESOLVED) → 409', async () => {
    const t = setup(ticket({ status: 'IN_PROGRESS' }), { status: 'COOKING', courierId: 'k1' });
    t.supportTicket.updateMany.mockResolvedValue({ count: 0 });
    const err = await t.svc.escalate('admin1', 'x', undefined, NOW).catch((e: unknown) => e);
    expect((err as AppException).code).toBe('TICKET_INVALID_STATE');
    expect(t.audit.record).not.toHaveBeenCalled();
  });
});

describe('ReportsService (admin) – detail & ganti kurir', () => {
  it('detail: kontak lengkap, REASSIGN_COURIER + impact, eskalasi', async () => {
    const t = setup(ticket(), { status: 'COOKING', courierId: 'k1' });
    const d = await t.svc.adminDetail('x', NOW);
    expect(d.allowedActions).toEqual(['REASSIGN_COURIER', 'CANCEL_JOB', 'NO_ACTION']);
    expect(d.impact).toEqual({ REASSIGN_COURIER: {}, CANCEL_JOB: { refundToCustomer: 38_000 } });
    expect(d.contacts).toEqual({
      customer: { id: 'c1', name: 'Pengguna c1', phone: '+62812000c1' },
      courier: { id: 'k1', name: 'Pengguna k1', phone: '+62812000k1' },
      merchant: { id: 'm1', name: 'Bakmi Jaya', phone: '+62221234567' },
    });
    expect(d).toMatchObject({ escalatedAt: null, escalationNote: null, overdue: false });
  });

  it('resolve REASSIGN_COURIER → lepas kurir (catatan diteruskan karena kurir pelapor), audit', async () => {
    const t = setup(ticket(), { status: 'READY', courierId: 'k1' });
    await t.svc.resolve('admin1', 'cticket000000000000000001', {
      action: 'REASSIGN_COURIER',
      message: 'Kurir lain akan menjemput.',
    });
    expect(t.orders.adminUnassignCourier).toHaveBeenCalledWith(
      'admin1',
      'o1',
      'k1',
      'Kurir lain akan menjemput.',
    );
    expect(t.audit.record.mock.calls[0][0]).toMatchObject({
      action: 'ticket.resolve',
      after: { resolution: 'REASSIGN_COURIER', previousCourierId: 'k1' },
    });
  });

  it('resolve REASSIGN_COURIER saat sudah diambil → 409, tiket tidak diklaim', async () => {
    const t = setup(ticket(), { status: 'PICKED_UP', courierId: 'k1' });
    const err = await t.svc
      .resolve('admin1', 'x', { action: 'REASSIGN_COURIER' })
      .catch((e: unknown) => e);
    expect((err as AppException).code).toBe('TICKET_INVALID_STATE');
    expect(t.supportTicket.updateMany).not.toHaveBeenCalled();
    expect(t.orders.adminUnassignCourier).not.toHaveBeenCalled();
  });

  it('pelepasan gagal (keduluan) → klaim tiket dikembalikan', async () => {
    const t = setup(ticket({ reporterId: 'c1', reporterRole: 'CUSTOMER' }), {
      status: 'COOKING',
      courierId: 'k1',
    });
    t.orders.adminUnassignCourier.mockRejectedValue(new Error('race'));
    await expect(
      t.svc.resolve('admin1', 'x', { action: 'REASSIGN_COURIER', message: 'Untuk pelanggan' }),
    ).rejects.toThrow('race');
    expect(t.supportTicket.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'OPEN', resolution: null }),
      }),
    );
  });

  it('pelapor bukan kurir → pesan keputusan tidak diteruskan ke kurir lama', async () => {
    const t = setup(ticket({ reporterId: 'c1', reporterRole: 'CUSTOMER' }), {
      status: 'COOKING',
      courierId: 'k1',
    });
    await t.svc.resolve('admin1', 'x', { action: 'REASSIGN_COURIER', message: 'Untuk pelanggan' });
    expect(t.orders.adminUnassignCourier).toHaveBeenCalledWith('admin1', 'o1', 'k1', null);
  });
});
