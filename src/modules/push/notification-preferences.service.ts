import { Injectable } from '@nestjs/common';
import { toWibDate, wibDateStart } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { NotificationPreference } from '@/infrastructure/prisma/generated/client';
import type { PushCategory } from './push.types';

export interface PreferencesResponse {
  orderOffers: boolean;
  orderStatus: boolean;
  wallet: boolean;
  reports: boolean;
  /** Menit 0–1439 WIB; null = tanpa jam sunyi. */
  quietStart: number | null;
  quietEnd: number | null;
}

export interface UpdatePreferencesInput {
  orderOffers?: boolean;
  orderStatus?: boolean;
  wallet?: boolean;
  reports?: boolean;
  quietStart?: number | null;
  quietEnd?: number | null;
}

const DEFAULTS: PreferencesResponse = {
  orderOffers: true,
  orderStatus: true,
  wallet: true,
  reports: true,
  quietStart: null,
  quietEnd: null,
};

/** Preferensi push per user. Default aktif semua, tanpa jam sunyi. */
@Injectable()
export class NotificationPreferencesService {
  constructor(private readonly prisma: PrismaService) {}

  async get(userId: string): Promise<PreferencesResponse> {
    const row = await this.prisma.notificationPreference.findUnique({ where: { userId } });
    return row ? toResponse(row) : { ...DEFAULTS };
  }

  async update(userId: string, input: UpdatePreferencesInput): Promise<PreferencesResponse> {
    const data = {
      ...(input.orderOffers !== undefined && { orderOffers: input.orderOffers }),
      ...(input.orderStatus !== undefined && { orderStatus: input.orderStatus }),
      ...(input.wallet !== undefined && { wallet: input.wallet }),
      ...(input.reports !== undefined && { reports: input.reports }),
      ...(input.quietStart !== undefined && { quietStart: input.quietStart }),
      ...(input.quietEnd !== undefined && { quietEnd: input.quietEnd }),
    };
    const row = await this.prisma.notificationPreference.upsert({
      where: { userId },
      update: data,
      create: { userId, ...data },
    });
    return toResponse(row);
  }

  /**
   * Apakah push kategori ini boleh dikirim ke user. Event kritis (tawaran order, pesanan baru)
   * selalu boleh. Selain itu: kategori harus aktif dan tidak sedang jam sunyi.
   */
  async allows(
    userId: string,
    category: PushCategory,
    critical: boolean,
    now: Date = new Date(),
  ): Promise<boolean> {
    if (critical) return true;
    const pref = await this.get(userId);
    if (!pref[category]) return false;
    return !inQuietHours(pref.quietStart, pref.quietEnd, now);
  }
}

function toResponse(row: NotificationPreference): PreferencesResponse {
  return {
    orderOffers: row.orderOffers,
    orderStatus: row.orderStatus,
    wallet: row.wallet,
    reports: row.reports,
    quietStart: row.quietStart,
    quietEnd: row.quietEnd,
  };
}

/** Menit dalam hari (WIB) untuk `now`. */
function wibMinuteOfDay(now: Date): number {
  return Math.floor((now.getTime() - wibDateStart(toWibDate(now)).getTime()) / 60_000);
}

/** Jendela jam sunyi [start, end), bisa melewati tengah malam (start > end). */
export function inQuietHours(start: number | null, end: number | null, now: Date): boolean {
  if (start === null || end === null || start === end) return false;
  const m = wibMinuteOfDay(now);
  return start < end ? m >= start && m < end : m >= start || m < end;
}
