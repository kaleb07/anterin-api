import type { AppConfig } from '@/config/app.config';
import type { FirebaseService } from '@/infrastructure/firebase/firebase.service';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { NotificationPreferencesService, inQuietHours } from '../notification-preferences.service';
import { PushDevicesService, maskToken } from '../push-devices.service';
import { PUSH_RULES, deepLink, safePushData } from '../push-templates';
import { PushNotificationsListener } from '../push-notifications.listener';
import { PushService } from '../push.service';
import type { PushJobData } from '../push.types';

const wib = (iso: string) => new Date(`${iso}+07:00`);

function pushService(over: {
  messaging?: unknown;
  activeTokens?: string[];
  redisSet?: string | null;
}) {
  const queue = { add: jest.fn().mockResolvedValue(undefined) };
  const redis = {
    set: jest.fn().mockResolvedValue('redisSet' in over ? over.redisSet : 'OK'),
  };
  const devices = {
    activeTokens: jest.fn().mockResolvedValue(over.activeTokens ?? []),
    revokeTokens: jest.fn().mockResolvedValue(undefined),
  };
  const firebase = { messaging: over.messaging ?? null } as unknown as FirebaseService;
  const svc = new PushService(
    queue as unknown as Queue<PushJobData>,
    { webUrl: 'https://app.test' } as AppConfig,
    redis as unknown as Redis,
    firebase,
    devices as unknown as PushDevicesService,
  );
  return { svc, queue, redis, devices };
}

describe('safePushData', () => {
  it('buang null/objek & kunci sensitif; type → jobType', () => {
    expect(
      safePushData({
        type: 'FOOD',
        id: 'o1',
        code: 'ANT-1',
        status: null,
        pin: '1234',
        address: 'Jl. Rahasia',
        nested: { a: 1 },
        qty: 3,
      }),
    ).toEqual({ jobType: 'FOOD', id: 'o1', code: 'ANT-1', qty: '3' });
  });
});

describe('deepLink', () => {
  it('halaman perantara /buka?type=… + id rujukan aman (rute per peran dipetakan FE)', () => {
    expect(deepLink('order.new', { id: 'o1' })).toBe('/buka?type=order.new&id=o1');
    expect(deepLink('offer.new', { id: 'j1', type: 'FOOD' })).toBe(
      '/buka?type=offer.new&id=j1&jobType=FOOD',
    );
    expect(deepLink('wallet.topup_approved', { topupId: 't1' })).toBe(
      '/buka?type=wallet.topup_approved&topupId=t1',
    );
    expect(deepLink('report.resolved', { ticketId: 'k1', amount: 5000 })).toBe(
      '/buka?type=report.resolved&ticketId=k1',
    );
  });

  it('nilai id yang tidak aman dibuang (tidak bisa membelokkan rute)', () => {
    expect(deepLink('order.new', { id: '../admin?x=1' })).toBe('/buka?type=order.new');
  });
});

describe('inQuietHours', () => {
  it('jendela biasa & lintas tengah malam', () => {
    expect(inQuietHours(22 * 60, 6 * 60, wib('2026-12-10T23:00'))).toBe(true);
    expect(inQuietHours(22 * 60, 6 * 60, wib('2026-12-10T05:00'))).toBe(true);
    expect(inQuietHours(22 * 60, 6 * 60, wib('2026-12-10T12:00'))).toBe(false);
    expect(inQuietHours(9 * 60, 17 * 60, wib('2026-12-10T12:00'))).toBe(true);
    expect(inQuietHours(null, null, wib('2026-12-10T23:00'))).toBe(false);
    expect(inQuietHours(600, 600, wib('2026-12-10T10:00'))).toBe(false); // start==end diabaikan
  });
});

describe('PushService.buildMessage', () => {
  it('data-only: judul/isi di data (SW FE yang menampilkan), urgency tinggi, tanpa blok notification', () => {
    const { svc } = pushService({});
    const msg = svc.buildMessage({
      type: 'order.new',
      title: 'Pesanan baru',
      body: 'ANT-1',
      url: '/buka?type=order.new&id=o1',
      data: { code: 'ANT-1', jobType: 'FOOD' },
      urgent: true,
      ttlSeconds: 300,
    });
    expect(msg.notification).toBeUndefined();
    expect(msg.data).toEqual({
      type: 'order.new',
      code: 'ANT-1',
      jobType: 'FOOD',
      title: 'Pesanan baru',
      body: 'ANT-1',
      url: '/buka?type=order.new&id=o1',
    });
    expect(msg.webpush?.headers).toMatchObject({ Urgency: 'high', TTL: '300' });
    expect(msg.webpush?.fcmOptions).toBeUndefined();
    expect(msg.android?.priority).toBe('high');
  });

  it('silent: data.silent=1 tanpa judul/isi', () => {
    const { svc } = pushService({});
    const msg = svc.buildMessage({ type: 'offer.closed', title: '', body: '', silent: true });
    expect(msg.notification).toBeUndefined();
    expect(msg.data).toEqual({ type: 'offer.closed', silent: '1' });
  });
});

describe('PushService.deliver', () => {
  const payload = { type: 'order.new', title: 't', body: 'b' };

  it('no-op saat FCM nonaktif (messaging null)', async () => {
    const { svc, devices } = pushService({ messaging: null, activeTokens: ['t1'] });
    expect(await svc.deliver({ userIds: ['u1'], payload })).toEqual({
      sent: 0,
      failed: 0,
      revoked: 0,
    });
    expect(devices.revokeTokens).not.toHaveBeenCalled();
  });

  it('cabut token yang ditolak permanen (UNREGISTERED)', async () => {
    const sendEachForMulticast = jest.fn().mockResolvedValue({
      successCount: 1,
      failureCount: 1,
      responses: [
        { success: true },
        { success: false, error: { code: 'messaging/registration-token-not-registered' } },
      ],
    });
    const { svc, devices } = pushService({
      messaging: { sendEachForMulticast },
      activeTokens: ['good', 'dead'],
    });
    const res = await svc.deliver({ userIds: ['u1'], payload });
    expect(res).toEqual({ sent: 1, failed: 1, revoked: 1 });
    expect(devices.revokeTokens).toHaveBeenCalledWith(['dead']);
  });

  it('chunking: >500 token → beberapa panggilan multicast', async () => {
    const sendEachForMulticast = jest.fn().mockImplementation((m: { tokens: string[] }) =>
      Promise.resolve({
        successCount: m.tokens.length,
        failureCount: 0,
        responses: m.tokens.map(() => ({ success: true })),
      }),
    );
    const tokens = Array.from({ length: 600 }, (_, i) => `t${i}`);
    const { svc } = pushService({ messaging: { sendEachForMulticast }, activeTokens: tokens });
    const res = await svc.deliver({ userIds: ['u1'], payload });
    expect(sendEachForMulticast).toHaveBeenCalledTimes(2);
    expect(res.sent).toBe(600);
  });
});

describe('PushService.enqueue', () => {
  const payload = { type: 'order.new', title: 't', body: 'b' };

  it('dedupe: enqueue kedua dalam jendela ditolak (SET NX gagal)', async () => {
    const { svc, queue } = pushService({ redisSet: null });
    await svc.enqueue(['u1'], payload, { dedupeKey: 'u1:order.new:o1' });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('tanpa penerima → tidak mengantre', async () => {
    const { svc, queue } = pushService({});
    await svc.enqueue([null, undefined], payload);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('dedupe id unik per user & referensi', async () => {
    const { svc, queue } = pushService({ redisSet: 'OK' });
    await svc.enqueue(['u1', 'u1', 'u2'], payload, { dedupeKey: 'ref' });
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(queue.add.mock.calls[0][1]).toMatchObject({ userIds: ['u1', 'u2'] });
  });
});

describe('PushDevicesService', () => {
  it('batas 5 perangkat: yang terlama dicabut saat daftar ke-6', async () => {
    const upsert = jest.fn().mockResolvedValue({
      id: 'd6',
      token: 'tok',
      platform: 'WEB',
      userAgent: null,
      lastSeenAt: new Date(),
      createdAt: new Date(),
    });
    const findMany = jest
      .fn()
      .mockResolvedValue(['d6', 'd5', 'd4', 'd3', 'd2', 'd1'].map((id) => ({ id })));
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const prisma = { pushDevice: { upsert, findMany, updateMany } } as unknown as PrismaService;
    const svc = new PushDevicesService(prisma);
    await svc.register('u1', { token: 'tok' });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['d1'] } },
      data: expect.any(Object),
    });
  });

  it('maskToken hanya menampilkan 6 karakter terakhir', () => {
    expect(maskToken('abcdefghij')).toBe('••••efghij');
    expect(maskToken('abc')).toBe('••••••');
  });
});

describe('NotificationPreferencesService.allows', () => {
  function prefsService(row: Record<string, unknown> | null) {
    const prisma = {
      notificationPreference: { findUnique: jest.fn().mockResolvedValue(row) },
    } as unknown as PrismaService;
    return new NotificationPreferencesService(prisma);
  }

  it('kritis selalu lolos walau kategori mati', async () => {
    const svc = prefsService({ orderOffers: false, quietStart: null, quietEnd: null });
    expect(await svc.allows('u1', 'orderOffers', true)).toBe(true);
  });

  it('non-kritis: kategori mati → ditolak', async () => {
    const svc = prefsService({
      orderStatus: false,
      wallet: true,
      reports: true,
      orderOffers: true,
      quietStart: null,
      quietEnd: null,
    });
    expect(await svc.allows('u1', 'orderStatus', false)).toBe(false);
  });

  it('default (tanpa baris) semua aktif', async () => {
    const svc = prefsService(null);
    expect(await svc.allows('u1', 'wallet', false)).toBe(true);
  });
});

describe('PushNotificationsListener', () => {
  function listener(allows: boolean) {
    const prefs = { allows: jest.fn().mockResolvedValue(allows) };
    const push = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const l = new PushNotificationsListener(
      prefs as unknown as NotificationPreferencesService,
      push as unknown as PushService,
    );
    return { l, prefs, push };
  }

  it('type tak terdaftar dilewati (mis. admin.*)', async () => {
    const { l, prefs, push } = listener(true);
    await l.onPushRequest({ userId: 'u1', type: 'admin.ticket_created', title: 't', body: 'b' });
    expect(prefs.allows).not.toHaveBeenCalled();
    expect(push.enqueue).not.toHaveBeenCalled();
  });

  it('terdaftar & diizinkan → mengantre dengan kategori & kekritisan dari peta', async () => {
    const { l, push } = listener(true);
    await l.onPushRequest({
      userId: 'm1',
      type: 'order.new',
      title: 'Pesanan baru',
      body: 'ANT-1',
      data: { type: 'FOOD', id: 'o1', code: 'ANT-1' },
    });
    expect(PUSH_RULES['order.new'].critical).toBe(true);
    expect(push.enqueue).toHaveBeenCalledTimes(1);
    const [ids, payload, opts] = push.enqueue.mock.calls[0];
    expect(ids).toEqual(['m1']);
    expect(payload).toMatchObject({
      type: 'order.new',
      urgent: true,
      url: '/buka?type=order.new&id=o1&jobType=FOOD',
    });
    expect(payload.data).toEqual({ jobType: 'FOOD', id: 'o1', code: 'ANT-1' });
    expect(opts.dedupeKey).toBe('m1:order.new:o1');
  });

  it('ditolak preferensi → tidak mengantre', async () => {
    const { l, push } = listener(false);
    await l.onPushRequest({ userId: 'u1', type: 'order.accepted', title: 't', body: 'b' });
    expect(push.enqueue).not.toHaveBeenCalled();
  });
});
