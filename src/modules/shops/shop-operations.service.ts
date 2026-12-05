import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { isPrismaKnownError } from '@/common/filters/prisma-error.mapper';
import { DAY_MS, toWibDate, wibDateStart, wibParts } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import type { CreateShopHolidayDto, PauseShopDto, UpdateShopSettingsDto } from './dto/shop.dto';
import type {
  MerchantShopResponse,
  ShopHolidayResponse,
  ShopSettingsResponse,
} from './dto/shop.response';
import { type DayHours, type Holiday, parseHHmm, scheduleStatus } from './opening-hours';
import { ShopsRepository, toDateColumn } from './shops.repository';
import { ShopsService, holidayResponse, settingsOf } from './shops.service';

/** Batas tanggal hari libur ke depan (hari). */
export const HOLIDAY_MAX_DAYS_AHEAD = 366;

export interface ShopJob {
  shopId?: string;
}

const invalid = (field: string, message: string) =>
  new AppException(
    ErrorCode.VALIDATION_ERROR,
    'Data yang dikirim tidak valid.',
    HttpStatus.BAD_REQUEST,
    [{ field, messages: [message] }],
  );

/**
 * Akhir "tutup sementara" (WIB):
 * - `minutes` → sekarang + menit;
 * - `untilEndOfDay` → akhir shift yang sedang berjalan bila warung sedang dalam jadwal (termasuk
 *   shift yang lewat tengah malam & tutup lebih awal karena libur), selain itu tengah malam WIB
 *   berikutnya.
 */
export function pauseUntil(
  opt: { minutes?: number; untilEndOfDay?: boolean },
  hours: DayHours[],
  holidays: Holiday[],
  now: Date,
): Date {
  if (opt.minutes) return new Date(now.getTime() + opt.minutes * 60_000);
  const s = scheduleStatus(hours, now, holidays);
  if (s.open && s.closesAt) return s.closesAt;
  return new Date(wibParts(now).midnightMs + DAY_MS);
}

/** Tanggal hari libur valid: format benar, tanggal nyata, hari ini (WIB) s.d. +366 hari. */
export function assertHolidayDate(date: string, now: Date): void {
  let start: Date;
  try {
    start = wibDateStart(date);
  } catch {
    throw invalid('date', 'Format tanggal YYYY-MM-DD.');
  }
  if (toWibDate(start) !== date) throw invalid('date', 'Tanggal tidak valid.');
  const today = toWibDate(now);
  const last = toWibDate(new Date(wibDateStart(today).getTime() + HOLIDAY_MAX_DAYS_AHEAD * DAY_MS));
  if (date < today || date > last) {
    throw invalid('date', `Pilih tanggal hari ini s.d. ${HOLIDAY_MAX_DAYS_AHEAD} hari ke depan.`);
  }
}

/**
 * Pengaturan operasional warung (M10): terima otomatis, batas pesanan berjalan, "tutup sementara"
 * dengan buka otomatis, dan hari libur / tutup lebih awal.
 */
@Injectable()
export class ShopOperationsService {
  private readonly logger = new Logger(ShopOperationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly shops: ShopsService,
    private readonly repo: ShopsRepository,
    @InjectQueue(QueueName.SHOPS) private readonly queue: Queue<ShopJob>,
  ) {}

  async getSettings(ownerId: string): Promise<ShopSettingsResponse> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    await this.shops.reopenExpiredBreaks(new Date(), shopId);
    return settingsOf(await this.prisma.shop.findUniqueOrThrow({ where: { id: shopId } }));
  }

  async updateSettings(ownerId: string, dto: UpdateShopSettingsDto): Promise<ShopSettingsResponse> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    const shop = await this.prisma.shop.update({
      where: { id: shopId },
      data: {
        autoAccept: dto.autoAccept,
        defaultPrepMinutes: dto.defaultPrepMinutes,
        // null = tanpa batas; tidak dikirim = tidak berubah.
        ...(dto.maxActiveOrders !== undefined && { maxActiveOrders: dto.maxActiveOrders }),
      },
    });
    return settingsOf(shop);
  }

  /** "Tutup sementara" → opStatus BREAK + breakUntil; job tertunda membuka lagi otomatis. */
  async pause(
    ownerId: string,
    dto: PauseShopDto,
    now: Date = new Date(),
  ): Promise<MerchantShopResponse> {
    if ((dto.minutes === undefined) === (dto.untilEndOfDay === undefined)) {
      throw invalid('minutes', 'Pilih salah satu: durasi (menit) atau sampai akhir hari.');
    }
    const shopId = await this.shops.getOwnedShopId(ownerId);
    const [hours, ops] = await Promise.all([
      this.repo.hoursFor([shopId]),
      this.repo.operationalFor([shopId], now),
    ]);
    const until = pauseUntil(dto, hours, ops.get(shopId)?.holidays ?? [], now);
    await this.prisma.shop.update({
      where: { id: shopId },
      data: { opStatus: 'BREAK', breakUntil: until, manualOpenAt: null },
    });
    await this.scheduleReopen(shopId, until);
    return this.shops.getMerchantShop(ownerId);
  }

  async listHolidays(ownerId: string): Promise<ShopHolidayResponse[]> {
    return this.shops.upcomingHolidays(await this.shops.getOwnedShopId(ownerId));
  }

  async createHoliday(
    ownerId: string,
    dto: CreateShopHolidayDto,
    now: Date = new Date(),
  ): Promise<ShopHolidayResponse> {
    assertHolidayDate(dto.date, now);
    const shopId = await this.shops.getOwnedShopId(ownerId);
    try {
      const row = await this.prisma.shopHoliday.create({
        data: {
          shopId,
          date: toDateColumn(dto.date),
          note: dto.note ?? null,
          closesEarlyMinute: dto.closesEarlyAt ? parseHHmm(dto.closesEarlyAt) : null,
        },
      });
      return holidayResponse(row);
    } catch (err) {
      if (isPrismaKnownError(err) && err.code === 'P2002') {
        throw new AppException(
          ErrorCode.CONFLICT,
          'Tanggal ini sudah ada di daftar libur.',
          HttpStatus.CONFLICT,
          { date: dto.date },
        );
      }
      throw err;
    }
  }

  async deleteHoliday(ownerId: string, id: string): Promise<void> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    const r = await this.prisma.shopHoliday.deleteMany({ where: { id, shopId } });
    if (r.count === 0) throw new NotFoundException();
  }

  /**
   * Job tertunda per jeda (jobId memuat waktu akhir, jadi jeda baru tidak bentrok dengan job lama;
   * job lama tidak berbuat apa-apa karena UPDATE-nya bersyarat). Gagal antre → sapuan tiap menit.
   */
  private async scheduleReopen(shopId: string, until: Date): Promise<void> {
    await this.queue
      .add(
        'break-end',
        { shopId },
        {
          delay: Math.max(0, until.getTime() - Date.now()),
          jobId: `shop-break-end-${shopId}-${until.getTime()}`,
          removeOnComplete: true,
          removeOnFail: 100,
        },
      )
      .catch((e: unknown) => {
        this.logger.warn(`Gagal menjadwalkan buka otomatis ${shopId}: ${String(e)}`);
      });
  }
}
