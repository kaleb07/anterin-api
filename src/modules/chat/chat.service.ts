import { HttpStatus, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { Redis } from 'ioredis';
import { ErrorCode } from '@/common/constants/error-codes';
import { JOB_STATUS_EVENT, type JobStatusEvent, type JobType } from '@/common/events/job-events';
import { AppException } from '@/common/exceptions/app.exception';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { ChatMessage, ChatThread } from '@/infrastructure/prisma/generated/client';
import type { ChatChannel } from '@/infrastructure/prisma/generated/enums';
import { RealtimeService } from '@/infrastructure/realtime/realtime.service';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';
import { shortName } from '@/modules/orders/order-presenter';
import { TERMINAL_STATUSES } from '@/modules/orders/order-state-machine';
import { OrdersQueryService } from '@/modules/orders/orders-query.service';
import { PARCEL_CANCELLED } from '@/modules/parcels/parcel-rules';
import { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
import { ShopsService } from '@/modules/shops/shops.service';
import { UsersService } from '@/modules/users/users.service';

/** Maks pesan per user per menit (anti-spam). */
export const CHAT_RATE_PER_MIN = 30;
export const CHAT_MAX_LENGTH = 1000;

export interface Participants {
  code: string;
  customerId: string;
  courierId: string | null;
  merchantId: string | null;
  shopName: string | null;
  ended: boolean;
}

export interface ChatMessageResponse {
  id: string;
  threadId: string;
  senderId: string;
  senderRole: string;
  /** Pesan milik user yang meminta. */
  mine: boolean;
  body: string;
  createdAt: Date;
}

export interface ChatThreadResponse {
  id: string;
  type: JobType;
  jobId: string;
  code: string;
  channel: ChatChannel;
  counterpart: {
    id: string;
    name: string;
    role: 'CUSTOMER' | 'COURIER' | 'MERCHANT';
    /** Foto profil lawan bicara (pemilik warung untuk MERCHANT); null → inisial. */
    avatarUrl: string | null;
  };
  lastMessage: string | null;
  lastMessageAt: Date | null;
  unread: number;
  closed: boolean;
}

/**
 * Dua peserta kanal: [kolom customerId, kolom partnerId]. Untuk COURIER_MERCHANT kolom customerId
 * berisi pemilik warung dan partnerId kurir yang sedang ditugaskan (null = belum ada).
 */
export function channelPair(
  channel: ChatChannel,
  p: Pick<Participants, 'customerId' | 'courierId' | 'merchantId'>,
): [string | null, string | null] {
  switch (channel) {
    case 'CUSTOMER_COURIER':
      return [p.customerId, p.courierId];
    case 'CUSTOMER_MERCHANT':
      return [p.customerId, p.merchantId];
    case 'COURIER_MERCHANT':
      return [p.merchantId, p.courierId];
  }
}

/**
 * Chat per pesanan (07, M11, K05): pelanggan↔kurir, pelanggan↔warung, dan kurir↔warung (pesanan
 * makanan). Disimpan di DB, didorong lewat socket event `chat:message`, dan ditutup otomatis saat
 * pesanan/kiriman berakhir. Kurir yang dilepas/diganti kehilangan akses ke kanal kurir.
 */
@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly realtime: RealtimeService,
    private readonly orders: OrdersQueryService,
    private readonly parcels: ParcelsQueryService,
    private readonly shops: ShopsService,
    private readonly users: UsersService,
  ) {}

  /** Buka (atau ambil) percakapan untuk sebuah pesanan. 404 bila user bukan peserta. */
  async open(
    userId: string,
    type: JobType,
    jobId: string,
    channel: ChatChannel,
  ): Promise<ChatThreadResponse> {
    const p = await this.participants(type, jobId);
    if (!p) throw new NotFoundException();
    if (type === 'PARCEL' && channel !== 'CUSTOMER_COURIER') {
      throw new AppException(
        ErrorCode.CHAT_UNAVAILABLE,
        'Kiriman barang tidak punya warung.',
        HttpStatus.CONFLICT,
      );
    }
    const [firstId, partnerId] = channelPair(channel, p);
    if (userId !== firstId && userId !== partnerId) throw new NotFoundException();
    if (!firstId || !partnerId) {
      throw new AppException(
        ErrorCode.CHAT_UNAVAILABLE,
        'Kurir belum ditugaskan.',
        HttpStatus.CONFLICT,
      );
    }
    const thread = await this.prisma.chatThread.upsert({
      where: { jobType_jobId_channel: { jobType: type, jobId, channel } },
      create: {
        jobType: type,
        jobId,
        jobCode: p.code,
        channel,
        customerId: firstId,
        partnerId,
        closedAt: p.ended ? new Date() : null,
      },
      // Kanal kurir (pelanggan↔kurir, kurir↔warung) selalu mengikuti kurir yang sedang ditugaskan.
      update: isCourierChannel(channel) ? { partnerId } : {},
    });
    return (await this.toThreads(userId, [thread]))[0];
  }

  async list(userId: string): Promise<ChatThreadResponse[]> {
    const threads = await this.prisma.chatThread.findMany({
      where: { OR: [{ customerId: userId }, { partnerId: userId }] },
      orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      take: 100,
    });
    return this.toThreads(userId, await this.withoutReplacedCourier(userId, threads));
  }

  async messages(
    userId: string,
    threadId: string,
    q: { before?: Date; limit: number },
  ): Promise<ChatMessageResponse[]> {
    await this.ownedThread(userId, threadId);
    const rows = await this.prisma.chatMessage.findMany({
      where: { threadId, ...(q.before && { createdAt: { lt: q.before } }) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit,
    });
    return rows.reverse().map((m) => toMessage(m, userId));
  }

  async send(
    user: { id: string; role: string },
    threadId: string,
    rawBody: string,
  ): Promise<ChatMessageResponse> {
    const thread = await this.ownedThread(user.id, threadId);
    const body = rawBody.trim();
    if (!body || body.length > CHAT_MAX_LENGTH) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [{ field: 'body', messages: [`Pesan 1–${CHAT_MAX_LENGTH} karakter.`] }],
      );
    }
    const p = thread.closedAt ? null : await this.participants(thread.jobType, thread.jobId);
    if (thread.closedAt || p?.ended) {
      if (!thread.closedAt) await this.close(thread.jobType, thread.jobId);
      throw new AppException(
        ErrorCode.CHAT_CLOSED,
        'Chat ditutup karena pesanan sudah selesai.',
        HttpStatus.CONFLICT,
      );
    }
    // Kanal kurir: kurir dilepas admin ("Ganti kurir") → tunggu kurir baru; kurir baru sudah
    // ditugaskan tapi thread belum dipindah → pindahkan dulu agar pesan tidak ke kurir lama.
    if (p && isCourierChannel(thread.channel) && p.courierId !== thread.partnerId) {
      if (!p.courierId) {
        throw new AppException(
          ErrorCode.CHAT_UNAVAILABLE,
          'Kurir belum ditugaskan.',
          HttpStatus.CONFLICT,
        );
      }
      await this.prisma.chatThread.update({
        where: { id: thread.id },
        data: { partnerId: p.courierId },
      });
      thread.partnerId = p.courierId;
    }
    const rateKey = `chat:rate:${user.id}`;
    const count = await this.redis.incr(rateKey);
    if (count === 1) await this.redis.expire(rateKey, 60);
    if (count > CHAT_RATE_PER_MIN) {
      throw new AppException(
        ErrorCode.TOO_MANY_REQUESTS,
        'Terlalu banyak pesan, coba lagi sebentar.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const now = new Date();
    const message = await this.prisma.$transaction(async (tx) => {
      const m = await tx.chatMessage.create({
        data: { threadId, senderId: user.id, senderRole: user.role, body, createdAt: now },
      });
      await tx.chatThread.update({
        where: { id: threadId },
        data: { lastMessageAt: now, lastMessagePreview: body.slice(0, 120) },
      });
      await tx.chatRead.upsert({
        where: { threadId_userId: { threadId, userId: user.id } },
        create: { threadId, userId: user.id, lastReadAt: now },
        update: { lastReadAt: now },
      });
      return m;
    });
    for (const id of [thread.customerId, thread.partnerId]) {
      this.realtime.toUser(id, 'chat:message', toMessage(message, id));
    }
    return toMessage(message, user.id);
  }

  async markRead(userId: string, threadId: string): Promise<void> {
    await this.ownedThread(userId, threadId);
    const now = new Date();
    await this.prisma.chatRead.upsert({
      where: { threadId_userId: { threadId, userId } },
      create: { threadId, userId, lastReadAt: now },
      update: { lastReadAt: now },
    });
  }

  /** Pesanan/kiriman berakhir → chat ditutup (07: "chat ditutup"). */
  @OnEvent(JOB_STATUS_EVENT)
  async onJobStatus(e: JobStatusEvent): Promise<void> {
    if (e.courierAssigned && e.courierId) {
      await this.rebindCourier(e.type, e.id, e.courierId);
    }
    if (e.courierUnassigned) await this.detachCourier(e.type, e.id, e.courierUnassigned.courierId);
    if (isEnded(e.type, e.status)) await this.close(e.type, e.id);
  }

  /**
   * Kurir (baru) ditugaskan: kanal kurir (pelanggan↔kurir, kurir↔warung) dipindah ke kurir itu.
   * Kurir lama tidak lagi peserta (daftar & akses 404) dan menerima `chat:closed` agar layar
   * chatnya ditutup.
   */
  async rebindCourier(type: JobType, jobId: string, courierId: string): Promise<void> {
    const stale = await this.prisma.chatThread.findMany({
      where: {
        jobType: type,
        jobId,
        channel: { in: [...COURIER_CHANNELS] },
        partnerId: { not: courierId },
      },
    });
    for (const { id, partnerId: oldCourierId } of stale) {
      await this.prisma.chatThread.update({ where: { id }, data: { partnerId: courierId } });
      this.realtime.toUser(oldCourierId, 'chat:closed', { threadId: id });
    }
  }

  /**
   * Kurir dilepas admin ("Ganti kurir"): kurir lama langsung kehilangan akses (lihat `ownedThread`
   * & `list`) dan menerima `chat:closed`; thread dipindah ke kurir baru saat penugasan berikutnya.
   */
  async detachCourier(type: JobType, jobId: string, oldCourierId: string): Promise<void> {
    const threads = await this.prisma.chatThread.findMany({
      where: {
        jobType: type,
        jobId,
        channel: { in: [...COURIER_CHANNELS] },
        partnerId: oldCourierId,
      },
    });
    for (const t of threads) this.realtime.toUser(oldCourierId, 'chat:closed', { threadId: t.id });
  }

  private async close(type: JobType, jobId: string): Promise<void> {
    const threads = await this.prisma.chatThread.findMany({
      where: { jobType: type, jobId, closedAt: null },
    });
    if (!threads.length) return;
    await this.prisma.chatThread.updateMany({
      where: { id: { in: threads.map((t) => t.id) } },
      data: { closedAt: new Date() },
    });
    for (const t of threads) {
      for (const id of [t.customerId, t.partnerId])
        this.realtime.toUser(id, 'chat:closed', { threadId: t.id });
    }
  }

  private async ownedThread(userId: string, threadId: string): Promise<ChatThread> {
    const t = await this.prisma.chatThread.findFirst({
      where: { id: threadId, OR: [{ customerId: userId }, { partnerId: userId }] },
    });
    if (!t) throw new NotFoundException();
    // Kanal kurir: kurir harus masih yang ditugaskan (kurir dilepas/diganti → 404).
    if (isCourierChannel(t.channel) && t.partnerId === userId) {
      const p = await this.participants(t.jobType, t.jobId);
      if (p?.courierId !== userId) throw new NotFoundException();
    }
    return t;
  }

  /** Daftar chat kurir: buang kanal kurir dari pekerjaan yang kurirnya sudah bukan dia lagi. */
  private async withoutReplacedCourier(userId: string, threads: ChatThread[]) {
    const mine = threads.filter((t) => t.partnerId === userId && isCourierChannel(t.channel));
    if (!mine.length) return threads;
    const ids = (type: JobType) => mine.filter((t) => t.jobType === type).map((t) => t.jobId);
    const [orders, parcels] = await Promise.all([
      this.prisma.order.findMany({
        where: { id: { in: ids('FOOD') } },
        select: { id: true, courierId: true },
      }),
      this.prisma.parcel.findMany({
        where: { id: { in: ids('PARCEL') } },
        select: { id: true, courierId: true },
      }),
    ]);
    const courierOf = new Map([...orders, ...parcels].map((j) => [j.id, j.courierId] as const));
    return threads.filter((t) => !mine.includes(t) || courierOf.get(t.jobId) === userId);
  }

  private async participants(type: JobType, jobId: string): Promise<Participants | null> {
    if (type === 'FOOD') {
      const o = await this.orders.getById(jobId).catch(() => null);
      if (!o) return null;
      return {
        code: o.code,
        customerId: o.customerId,
        courierId: o.courierId,
        merchantId: (await this.shops.pickupInfo(o.shopId)).ownerId,
        shopName: o.shopName,
        ended: isEnded('FOOD', o.status),
      };
    }
    const p = (await this.parcels.byIds([jobId]))[0];
    if (!p) return null;
    return {
      code: p.code,
      customerId: p.senderId,
      courierId: p.courierId,
      merchantId: null,
      shopName: null,
      ended: isEnded('PARCEL', p.status),
    };
  }

  private async toThreads(userId: string, threads: ChatThread[]): Promise<ChatThreadResponse[]> {
    if (!threads.length) return [];
    const unread = await this.prisma.$queryRaw<{ thread_id: string; n: bigint }[]>`
      SELECT m.thread_id, count(*) AS n
      FROM chat_messages m
      LEFT JOIN chat_reads r ON r.thread_id = m.thread_id AND r.user_id = ${userId}
      WHERE m.thread_id = ANY(${threads.map((t) => t.id)}) AND m.sender_id <> ${userId}
        AND (r.last_read_at IS NULL OR m.created_at > r.last_read_at)
      GROUP BY m.thread_id`;
    const unreadBy = new Map(unread.map((u) => [u.thread_id, Number(u.n)]));
    const rows = await Promise.all(
      threads.map(async (t) => {
        const iAmCustomer = t.customerId === userId;
        let counterpart: Omit<ChatThreadResponse['counterpart'], 'avatarUrl'>;
        if (t.channel === 'COURIER_MERCHANT') {
          if (iAmCustomer) {
            // Saya pemilik warung → lawan bicara kurir.
            const c = await this.users.findById(t.partnerId);
            counterpart = { id: t.partnerId, name: shortName(c?.name ?? ''), role: 'COURIER' };
          } else {
            // Saya kurir → lawan bicara warung (nama warung).
            const p = await this.participants(t.jobType, t.jobId);
            counterpart = { id: t.customerId, name: p?.shopName ?? '', role: 'MERCHANT' };
          }
        } else if (!iAmCustomer) {
          const c = await this.users.findById(t.customerId);
          counterpart = { id: t.customerId, name: shortName(c?.name ?? ''), role: 'CUSTOMER' };
        } else if (t.channel === 'CUSTOMER_COURIER') {
          const c = await this.users.findById(t.partnerId);
          counterpart = { id: t.partnerId, name: shortName(c?.name ?? ''), role: 'COURIER' };
        } else {
          const p = await this.participants(t.jobType, t.jobId);
          counterpart = { id: t.partnerId, name: p?.shopName ?? '', role: 'MERCHANT' };
        }
        return {
          id: t.id,
          type: t.jobType,
          jobId: t.jobId,
          code: t.jobCode,
          channel: t.channel,
          counterpart,
          lastMessage: t.lastMessagePreview,
          lastMessageAt: t.lastMessageAt,
          unread: unreadBy.get(t.id) ?? 0,
          closed: t.closedAt !== null,
        };
      }),
    );
    const avatars = await this.users.avatarUrls(rows.map((r) => r.counterpart.id));
    return rows.map((r) => ({
      ...r,
      counterpart: { ...r.counterpart, avatarUrl: avatars.get(r.counterpart.id) ?? null },
    }));
  }
}

/** Kanal yang pesertanya kurir yang sedang ditugaskan (kolom partnerId). */
export const COURIER_CHANNELS: readonly ChatChannel[] = ['CUSTOMER_COURIER', 'COURIER_MERCHANT'];

export function isCourierChannel(channel: ChatChannel): boolean {
  return COURIER_CHANNELS.includes(channel);
}

function isEnded(type: JobType, status: string): boolean {
  return type === 'FOOD'
    ? (TERMINAL_STATUSES as readonly string[]).includes(status)
    : status === 'DELIVERED' || (PARCEL_CANCELLED as readonly string[]).includes(status);
}

function toMessage(m: ChatMessage, viewerId: string): ChatMessageResponse {
  return {
    id: m.id,
    threadId: m.threadId,
    senderId: m.senderId,
    senderRole: m.senderRole,
    mine: m.senderId === viewerId,
    body: m.body,
    createdAt: m.createdAt,
  };
}
