import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { JOB_STATUS_EVENT, type JobStatusEvent } from '@/common/events/job-events';
import { shortName } from '@/modules/orders/order-presenter';
import { OrdersQueryService } from '@/modules/orders/orders-query.service';
import { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
import { ShopsService } from '@/modules/shops/shops.service';
import { UsersService } from '@/modules/users/users.service';
import { type NotifyInput, NotificationsService, rupiah } from './notifications.service';

type Note = [userId: string | null | undefined, input: Omit<NotifyInput, 'category' | 'data'>];

/**
 * Status pesanan/kiriman → notifikasi in-app ke pihak yang relevan (13, M01/M16, K09, K12).
 * Dipisah dari NotificationsModule agar modul domain bisa memakai NotificationsService tanpa siklus.
 */
@Injectable()
export class JobNotificationsListener {
  private readonly logger = new Logger(JobNotificationsListener.name);

  constructor(
    private readonly notifications: NotificationsService,
    private readonly orders: OrdersQueryService,
    private readonly parcels: ParcelsQueryService,
    private readonly shops: ShopsService,
    private readonly users: UsersService,
  ) {}

  @OnEvent(JOB_STATUS_EVENT)
  async onJobStatus(e: JobStatusEvent): Promise<void> {
    try {
      const notes = e.courierUnassigned
        ? await this.forUnassigned(e)
        : e.type === 'FOOD'
          ? await this.forOrder(e)
          : await this.forParcel(e);
      const data = { type: e.type, id: e.id, code: e.code, status: e.status };
      for (const [userId, input] of notes) {
        if (userId) await this.notifications.notify(userId, { ...input, category: 'ORDER', data });
      }
    } catch (err) {
      this.logger.warn(`Notifikasi ${e.type} ${e.code} gagal: ${String(err)}`);
    }
  }

  private async courierName(courierId: string | null): Promise<string> {
    if (!courierId) return 'Kurir';
    return shortName((await this.users.findById(courierId))?.name ?? 'Kurir');
  }

  /** Admin "Ganti kurir": kurir lama dilepas, pelanggan (& warung) diberi tahu kurir dicari ulang. */
  private async forUnassigned(e: JobStatusEvent): Promise<Note[]> {
    const old = e.courierUnassigned!;
    const notes: Note[] = [
      [
        old.courierId,
        {
          type: 'job.reassigned',
          title: 'Order dialihkan admin',
          body: `${e.code} dialihkan ke kurir lain oleh tim Antarin. Pendapatan Rp0.`,
        },
      ],
    ];
    if (e.type === 'FOOD') {
      const o = await this.orders.getById(e.id);
      const merchantId = (await this.shops.pickupInfo(o.shopId)).ownerId;
      notes.push(
        [
          o.customerId,
          {
            type: 'order.courier_reassigning',
            title: 'Mencari kurir pengganti',
            body: `Kami sedang mencarikan kurir lain untuk pesananmu di ${o.shopName}.`,
          },
        ],
        [
          merchantId,
          {
            type: 'order.courier_reassigning',
            title: 'Kurir diganti',
            body: `Kurir untuk ${o.code} sedang dicarikan pengganti.`,
          },
        ],
      );
    } else {
      notes.push([
        e.customerId,
        {
          type: 'parcel.courier_reassigning',
          title: 'Mencari kurir pengganti',
          body: `Kami sedang mencarikan kurir lain untuk kiriman ${e.code}.`,
        },
      ]);
    }
    return notes;
  }

  private async forOrder(e: JobStatusEvent): Promise<Note[]> {
    const o = await this.orders.getById(e.id);
    const merchantId = (await this.shops.pickupInfo(o.shopId)).ownerId;
    const items = o.items.filter((i) => !i.removedAt).reduce((s, i) => s + i.qty, 0);
    if (e.courierAssigned) {
      const courier = await this.courierName(o.courierId);
      return [
        [
          o.customerId,
          {
            type: 'order.courier_assigned',
            title: 'Kurir ditemukan',
            body: `${courier} akan mengambil pesananmu di ${o.shopName}.`,
          },
        ],
        [
          merchantId,
          {
            type: 'order.courier_assigned',
            title: 'Kurir menuju warung',
            body: `${courier} akan mengambil ${o.code}.`,
          },
        ],
      ];
    }
    switch (e.status) {
      case 'PENDING_MERCHANT':
        return [
          [
            merchantId,
            {
              type: 'order.new',
              title: 'Pesanan baru',
              body: `${o.code} · ${items} item — terima dalam 5 menit.`,
            },
          ],
        ];
      case 'ACCEPTED':
        return [
          [
            o.customerId,
            {
              type: 'order.accepted',
              title: 'Pesanan diterima warung',
              body: `${o.shopName} sudah menerima pesananmu.`,
            },
          ],
        ];
      case 'COOKING':
        return [
          [
            o.customerId,
            {
              type: 'order.cooking',
              title: 'Pesanan sedang dimasak',
              body: `${o.shopName} mulai memasak pesananmu.`,
            },
          ],
        ];
      case 'PICKED_UP':
        return [
          [
            o.customerId,
            {
              type: 'order.picked_up',
              title: 'Kurir menuju alamatmu',
              body: `${await this.courierName(o.courierId)} membawa pesanan ${o.shopName}.`,
            },
          ],
        ];
      case 'DELIVERED':
        return [
          [
            o.customerId,
            {
              type: 'order.delivered',
              title: 'Pesanan sampai',
              body: `Selamat menikmati! Beri ulasan untuk ${o.shopName}.`,
            },
          ],
          [
            merchantId,
            {
              type: 'order.settled',
              title: 'Pesanan selesai',
              body: `${rupiah(o.merchantEarning)} dari ${o.code} masuk ke saldo warung.`,
            },
          ],
          [
            o.courierId,
            {
              type: 'order.settled',
              title: 'Order selesai',
              body: `Pendapatan ${rupiah(o.courierEarning)} dari ${o.code} masuk ke saldo.`,
            },
          ],
        ];
      case 'REJECTED':
        return [
          [
            o.customerId,
            {
              type: 'order.rejected',
              title: 'Pesanan ditolak warung',
              body: `${o.shopName} tidak bisa memproses pesanan. Saldo ${rupiah(o.total)} dikembalikan.`,
            },
          ],
        ];
      case 'AUTO_CANCELLED':
        return [
          [
            o.customerId,
            {
              type: 'order.auto_cancelled',
              title: 'Pesanan batal otomatis',
              body: `Warung tidak merespons dalam 5 menit. Saldo ${rupiah(o.total)} dikembalikan.`,
            },
          ],
          [
            merchantId,
            {
              type: 'order.auto_cancelled',
              title: 'Pesanan batal otomatis',
              body: `${o.code} tidak direspons dalam 5 menit.`,
            },
          ],
        ];
      case 'CANCELLED_BY_CUSTOMER':
        return [
          [
            merchantId,
            {
              type: 'order.cancelled_by_customer',
              title: 'Pesanan dibatalkan pelanggan',
              body: `${o.code} dibatalkan sebelum dimasak. Jangan diproses.`,
            },
          ],
          [
            o.courierId,
            {
              type: 'order.cancelled_by_customer',
              title: 'Order dibatalkan',
              body: `${o.code} dibatalkan pelanggan. Pendapatan Rp0.`,
            },
          ],
        ];
      case 'CANCELLED_BY_ADMIN':
        return [
          [
            o.customerId,
            {
              type: 'order.cancelled_by_admin',
              title: 'Pesanan dibatalkan admin',
              body: `Saldo ${rupiah(o.total)} untuk ${o.code} dikembalikan.`,
            },
          ],
          [
            merchantId,
            {
              type: 'order.cancelled_by_admin',
              title: 'Pesanan dibatalkan admin',
              body: `${o.code} dibatalkan oleh tim Antarin.`,
            },
          ],
          [
            o.courierId,
            {
              type: 'order.cancelled_by_admin',
              title: 'Order dibatalkan admin',
              body: `${o.code} dibatalkan oleh tim Antarin.`,
            },
          ],
        ];
      default:
        return [];
    }
  }

  private async forParcel(e: JobStatusEvent): Promise<Note[]> {
    const p = (await this.parcels.byIds([e.id]))[0];
    if (!p) return [];
    const to = p.dropAddress.split(',')[0];
    if (e.courierAssigned) {
      return [
        [
          p.senderId,
          {
            type: 'parcel.courier_assigned',
            title: 'Kurir ditugaskan',
            body: `${await this.courierName(p.courierId)} menuju lokasi jemput.`,
          },
        ],
      ];
    }
    switch (e.status) {
      case 'PICKED_UP':
        return [
          [
            p.senderId,
            {
              type: 'parcel.picked_up',
              title: 'Paket sudah diambil kurir',
              body: `Kiriman ke ${to} sedang diantar ${await this.courierName(p.courierId)}.`,
            },
          ],
        ];
      case 'DELIVERED':
        return [
          [
            p.senderId,
            {
              type: 'parcel.delivered',
              title: 'Paket diterima',
              body: `Kiriman ${p.code} ke ${to} sudah diterima.`,
            },
          ],
          [
            p.courierId,
            {
              type: 'parcel.settled',
              title: 'Kiriman selesai',
              body: `Pendapatan ${rupiah(p.courierEarning)} dari ${p.code} masuk ke saldo.`,
            },
          ],
        ];
      case 'NO_COURIER':
        return [
          [
            p.senderId,
            {
              type: 'parcel.no_courier',
              title: 'Kurir tidak ditemukan',
              body: `Saldo ${rupiah(p.total)} untuk ${p.code} dikembalikan.`,
            },
          ],
        ];
      case 'CANCELLED_BY_CUSTOMER':
        return [
          [
            p.courierId,
            {
              type: 'parcel.cancelled_by_sender',
              title: 'Order dibatalkan pengirim',
              body: `${p.code} dibatalkan. Pendapatan Rp0, tidak memengaruhi rating.`,
            },
          ],
        ];
      case 'CANCELLED_BY_ADMIN':
        return [
          [
            p.senderId,
            {
              type: 'parcel.cancelled_by_admin',
              title: 'Kiriman dibatalkan admin',
              body: `Saldo ${rupiah(p.total)} untuk ${p.code} dikembalikan.`,
            },
          ],
          [
            p.courierId,
            {
              type: 'parcel.cancelled_by_admin',
              title: 'Kiriman dibatalkan admin',
              body: `${p.code} dibatalkan oleh tim Antarin.`,
            },
          ],
        ];
      default:
        return [];
    }
  }
}
