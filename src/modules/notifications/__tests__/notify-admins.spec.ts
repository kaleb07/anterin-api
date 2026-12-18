import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { MailService } from '@/infrastructure/mail/mail.service';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { RealtimeService } from '@/infrastructure/realtime/realtime.service';
import type { UsersService } from '@/modules/users/users.service';
import { NotificationsService } from '../notifications.service';

function setup(admins: Array<{ id: string }>, failCreate = false) {
  const findMany = jest.fn().mockResolvedValue(admins);
  const create = jest.fn(({ data }: { data: Record<string, unknown> }) =>
    failCreate
      ? Promise.reject(new Error('db down'))
      : Promise.resolve({
          id: `n-${String(data.userId)}`,
          ...data,
          readAt: null,
          createdAt: new Date(),
        }),
  );
  const toUser = jest.fn();
  const emit = jest.fn();
  const svc = new NotificationsService(
    { user: { findMany }, notification: { create } } as unknown as PrismaService,
    { toUser } as unknown as RealtimeService,
    {} as MailService,
    {} as UsersService,
    { emit } as unknown as EventEmitter2,
  );
  return { svc, findMany, create, toUser, emit };
}

const input = {
  category: 'SYSTEM' as const,
  type: 'admin.ticket_created',
  title: 'Laporan baru',
  body: 'TKT-1 · Pesanan tidak sampai untuk ANT-1.',
  data: { ticketId: 't1', code: 'TKT-1' },
};

describe('NotificationsService.notifyAdmins', () => {
  it('mengirim ke semua admin AKTIF + dorong real-time', async () => {
    const { svc, findMany, create, toUser } = setup([{ id: 'a1' }, { id: 'a2' }]);
    await svc.notifyAdmins(input);
    expect(findMany).toHaveBeenCalledWith({
      where: { role: 'ADMIN', status: 'ACTIVE' },
      select: { id: true },
    });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls.map((c) => c[0].data.userId)).toEqual(['a1', 'a2']);
    expect(toUser).toHaveBeenCalledWith(
      'a1',
      'notification',
      expect.objectContaining({ type: input.type }),
    );
  });

  it('best-effort: kegagalan tidak dilempar ke aksi pemicu', async () => {
    const { svc } = setup([{ id: 'a1' }], true);
    await expect(svc.notifyAdmins(input)).resolves.toBeUndefined();
  });
});
