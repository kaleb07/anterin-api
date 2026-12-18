import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PUSH_REQUEST_EVENT, type PushRequestEvent } from '@/common/events/push-events';
import { type Paginated, paginate } from '@/common/dto/pagination.dto';
import type { EmailTemplateKey } from '@/infrastructure/mail/default-templates';
import { MailService } from '@/infrastructure/mail/mail.service';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Notification, Prisma } from '@/infrastructure/prisma/generated/client';
import type { NotificationCategory } from '@/infrastructure/prisma/generated/enums';
import { RealtimeService } from '@/infrastructure/realtime/realtime.service';
import { UsersService } from '@/modules/users/users.service';

export interface NotifyInput {
  category: NotificationCategory;
  /** Kunci stabil untuk FE (ikon & navigasi), mis. "order.accepted". */
  type: string;
  title: string;
  body: string;
  /** Rujukan untuk navigasi, mis. { orderId, code }. */
  data?: Record<string, string | number | null>;
}

export interface NotificationResponse {
  id: string;
  category: NotificationCategory;
  type: string;
  title: string;
  body: string;
  data: Record<string, unknown> | null;
  read: boolean;
  createdAt: Date;
}

/**
 * Notifikasi in-app (13, K09): disimpan di tabel, didorong real-time lewat socket event
 * `notification` ke room `user:<id>`, dan opsional dikirim email untuk event penting.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly mail: MailService,
    private readonly users: UsersService,
    private readonly events: EventEmitter2,
  ) {}

  async notify(
    userId: string,
    input: NotifyInput,
    email?: { template: EmailTemplateKey; vars: Record<string, string> },
  ): Promise<Notification> {
    const n = await this.prisma.notification.create({
      data: {
        userId,
        category: input.category,
        type: input.type,
        title: input.title,
        body: input.body,
        data: input.data ?? undefined,
      },
    });
    this.realtime.toUser(userId, 'notification', toResponse(n));
    // Pelengkap push (FCM): modul push mendengar event ini, memetakan via push-templates, lalu
    // mengantre. Kegagalan push tidak boleh memengaruhi notifikasi in-app (sumber kebenaran).
    this.events.emit(PUSH_REQUEST_EVENT, {
      userId,
      type: n.type,
      title: n.title,
      body: n.body,
      data: input.data,
    } satisfies PushRequestEvent);
    if (email) {
      const user = await this.users.findById(userId);
      if (user && user.status !== 'DELETED') {
        await this.mail.enqueue(
          email.template,
          { email: user.email, name: user.name },
          {
            name: user.name,
            ...email.vars,
          },
        );
      }
    }
    return n;
  }

  /**
   * Notifikasi ke semua admin aktif untuk antrean yang perlu ditindak (verifikasi mitra, top up,
   * penarikan, tiket). Best-effort: kegagalan dicatat dan tidak menggagalkan aksi pemicunya.
   * Tipe `admin.*` (lihat FE adminNotificationHref).
   */
  async notifyAdmins(input: NotifyInput): Promise<void> {
    try {
      const admins = await this.prisma.user.findMany({
        where: { role: 'ADMIN', status: 'ACTIVE' },
        select: { id: true },
      });
      await Promise.all(admins.map((a) => this.notify(a.id, input)));
    } catch (err) {
      this.logger.warn(`Gagal mengirim notifikasi admin ${input.type}: ${String(err)}`);
    }
  }

  async list(
    userId: string,
    q: { category?: NotificationCategory; page: number; limit: number; skip: number },
  ): Promise<Paginated<NotificationResponse> & { unreadCount: number }> {
    const where: Prisma.NotificationWhereInput = {
      userId,
      ...(q.category && { category: q.category }),
    };
    const [rows, total, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: q.skip,
        take: q.limit,
      }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { userId, readAt: null } }),
    ]);
    return { ...paginate(rows.map(toResponse), total, q), unreadCount };
  }

  /** "Tandai dibaca": semua, atau id tertentu (milik user). */
  async markRead(userId: string, ids?: string[]): Promise<{ updated: number }> {
    const r = await this.prisma.notification.updateMany({
      where: { userId, readAt: null, ...(ids?.length && { id: { in: ids } }) },
      data: { readAt: new Date() },
    });
    return { updated: r.count };
  }
}

function toResponse(n: Notification): NotificationResponse {
  return {
    id: n.id,
    category: n.category,
    type: n.type,
    title: n.title,
    body: n.body,
    data: (n.data as Record<string, unknown> | null) ?? null,
    read: n.readAt !== null,
    createdAt: n.createdAt,
  };
}

/** Rupiah untuk teks notifikasi: 51000 → "Rp51.000". */
export const rupiah = (n: number) => `Rp${n.toLocaleString('id-ID')}`;
