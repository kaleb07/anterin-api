import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { runInBackground } from '@/common/background/background-tasks';
import { newId } from '@/common/utils/id';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { NotificationsService } from '@/modules/notifications/notifications.service';
import { ServiceAreasService } from './service-areas.service';

export interface WaitlistInput {
  lat: number;
  lng: number;
  label?: string | null;
}

export interface WaitlistEntryView {
  lat: number;
  lng: number;
  label: string | null;
  createdAt: Date;
  notifiedAt: Date | null;
}

interface EntryRow {
  lat: number;
  lng: number;
  label: string | null;
  created_at: Date;
  notified_at: Date | null;
}

/** Baris yang diklaim untuk dinotifikasi (+ data area dari UPDATE … FROM). */
export interface ClaimedRow {
  user_id: string;
  label: string | null;
  area_id: string;
  area_name: string;
  city: string;
  serves_food: boolean;
  serves_parcel: boolean;
}

export const WAITLIST_LABEL_MAX = 120;

/** Label dari FE: trim; kosong → null; dipotong ke 120 karakter (DTO sudah menolak yang lebih). */
export function normalizeWaitlistLabel(label: string | null | undefined): string | null {
  const v = label?.trim();
  return v ? v.slice(0, WAITLIST_LABEL_MAX) : null;
}

/** Teks notifikasi `area.available` (gaya salinan notifikasi lain: kalimat pendek, "kamu"). */
export function areaAvailableCopy(
  area: { name: string; food: boolean; parcel: boolean },
  label: string | null,
): { title: string; body: string } {
  const what =
    area.food && area.parcel
      ? 'pesan makanan dan kirim barang'
      : area.parcel && !area.food
        ? 'kirim barang'
        : 'pesan makanan';
  return {
    title: `Antarin sudah tersedia di ${area.name}`,
    body: `Kamu sekarang bisa ${what} di sekitar ${label ?? area.name}.`,
  };
}

/**
 * Daftar tunggu area (01d "Kabari saya saat tersedia"): pelanggan di luar area aktif menyimpan satu
 * titik; saat admin membuat/mengaktifkan/menggeser area aktif yang memuat titik itu, pelanggan
 * diberi notifikasi in-app `area.available` (tanpa email) — tepat sekali per pendaftaran.
 */
@Injectable()
export class AreaWaitlistService {
  private readonly logger = new Logger(AreaWaitlistService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: ServiceAreasService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Daftar / ganti titik (upsert per user) — status notifikasi direset. */
  async join(userId: string, input: WaitlistInput): Promise<WaitlistEntryView> {
    const hit = await this.areas.locate({ lat: input.lat, lng: input.lng });
    if (hit?.active) {
      throw new AppException(
        ErrorCode.AREA_ALREADY_AVAILABLE,
        `Antarin sudah tersedia di ${hit.name}.`,
        HttpStatus.CONFLICT,
        { area: { id: hit.id, name: hit.name, city: hit.city } },
      );
    }
    const label = normalizeWaitlistLabel(input.label);
    const rows = await this.prisma.$queryRaw<EntryRow[]>`
      INSERT INTO area_waitlist (id, user_id, location, label, notified_at, created_at, updated_at)
      VALUES (${newId()}, ${userId}, ST_SetSRID(ST_MakePoint(${input.lng}, ${input.lat}), 4326),
              ${label}, NULL, now(), now())
      ON CONFLICT (user_id) DO UPDATE
        SET location = EXCLUDED.location, label = EXCLUDED.label, notified_at = NULL,
            created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at
      RETURNING ST_Y(location) AS lat, ST_X(location) AS lng, label, created_at, notified_at`;
    return toView(rows[0]);
  }

  async get(userId: string): Promise<WaitlistEntryView | null> {
    const rows = await this.prisma.$queryRaw<EntryRow[]>`
      SELECT ST_Y(location) AS lat, ST_X(location) AS lng, label, created_at, notified_at
      FROM area_waitlist WHERE user_id = ${userId}`;
    return rows[0] ? toView(rows[0]) : null;
  }

  /** Idempoten. */
  async leave(userId: string): Promise<void> {
    await this.prisma.areaWaitlistEntry.deleteMany({ where: { userId } });
  }

  /**
   * Dipanggil setelah area tersimpan (commit) — tidak menunggu & tidak pernah melempar, agar
   * permintaan admin tidak gagal karena notifikasi.
   */
  notifyAreaAvailableInBackground(areaId: string): void {
    runInBackground(
      this.notifyAreaAvailable(areaId).catch((err: unknown) => {
        this.logger.error(`Notifikasi daftar tunggu area ${areaId} gagal: ${String(err)}`);
      }),
    );
  }

  /**
   * Klaim atomik baris yang belum dinotifikasi & berada di dalam area aktif (`notified_at` diisi
   * dalam satu UPDATE → panggilan berulang/bersamaan tidak menggandakan notifikasi), lalu kirim
   * notifikasi in-app per user. Bila pengiriman ke satu user gagal, klaimnya dilepas lagi agar
   * dicoba pada pemicu berikutnya. Mengembalikan jumlah notifikasi terkirim.
   */
  async notifyAreaAvailable(areaId: string): Promise<number> {
    const claimed = await this.prisma.$queryRaw<ClaimedRow[]>`
      UPDATE area_waitlist w
      SET notified_at = now(), updated_at = now()
      FROM service_areas a
      WHERE a.id = ${areaId} AND a.active AND a.polygon IS NOT NULL
        AND w.notified_at IS NULL
        AND ST_Contains(a.polygon, w.location)
        AND EXISTS (SELECT 1 FROM users u WHERE u.id = w.user_id AND u.status <> 'DELETED')
      RETURNING w.user_id, w.label, a.id AS area_id, a.name AS area_name, a.city,
                a.serves_food, a.serves_parcel`;
    let sent = 0;
    for (const row of claimed) {
      const copy = areaAvailableCopy(
        { name: row.area_name, food: row.serves_food, parcel: row.serves_parcel },
        row.label,
      );
      try {
        // Tanpa argumen email → hanya in-app (+ socket `notification`).
        await this.notifications.notify(row.user_id, {
          category: 'SYSTEM',
          type: 'area.available',
          title: copy.title,
          body: copy.body,
          data: { areaId: row.area_id, areaName: row.area_name, city: row.city },
        });
        sent += 1;
      } catch (err) {
        this.logger.warn(`Notifikasi area.available ke ${row.user_id} gagal: ${String(err)}`);
        await this.prisma.areaWaitlistEntry
          .updateMany({
            where: { userId: row.user_id, notifiedAt: { not: null } },
            data: { notifiedAt: null },
          })
          .catch((e: unknown) =>
            this.logger.error(`Gagal melepas klaim daftar tunggu ${row.user_id}: ${String(e)}`),
          );
      }
    }
    return sent;
  }
}

function toView(r: EntryRow): WaitlistEntryView {
  return {
    lat: Number(r.lat),
    lng: Number(r.lng),
    label: r.label,
    createdAt: r.created_at,
    notifiedAt: r.notified_at,
  };
}
