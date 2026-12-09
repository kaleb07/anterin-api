import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Prisma } from '@/infrastructure/prisma/generated/client';

const rupiah = z.number().int().min(0).max(10_000_000);

/** Skema & default setiap pengaturan. Nilai di DB (tabel settings) menimpa default. */
export const SETTING_SCHEMAS = {
  /** Ongkir makanan — default mengikuti desain: Rp5.000 untuk 1 km pertama + Rp1.000/km. */
  'pricing.food': z
    .object({
      baseFee: rupiah,
      baseKm: z.number().int().min(0).max(20),
      perKm: rupiah,
      /** A09 "Jarak maksimal": checkout ditolak bila rute warung → pelanggan lebih jauh. */
      maxDistanceKm: z.number().int().min(1).max(50).default(8),
    })
    .default({ baseFee: 5_000, baseKm: 1, perKm: 1_000, maxDistanceKm: 8 }),
  /** Ongkir barang — task: Kecil 14.000 / Sedang 18.000 / Besar 25.000 + Rp1.000/kg di atas 3 kg. */
  'pricing.parcel': z
    .object({
      small: rupiah,
      medium: rupiah,
      large: rupiah,
      freeKg: z.number().int().min(0).max(50),
      perKgAbove: rupiah,
    })
    .default({ small: 14_000, medium: 18_000, large: 25_000, freeKg: 3, perKgAbove: 1_000 }),
  /** Komisi merchant & potongan kurir (persen) — dipakai settlement Fase 6. */
  'finance.fees': z
    .object({
      merchantCommissionPct: z.number().int().min(0).max(50),
      courierCutPct: z.number().int().min(0).max(50),
    })
    .default({ merchantCommissionPct: 10, courierCutPct: 10 }),
  /** Rekening tujuan top up (11c). Placeholder sampai rekening final ditentukan. */
  'finance.adminBank': z
    .object({
      bankName: z.string().min(1).max(40),
      accountNumber: z.string().min(1).max(40),
      holderName: z.string().min(1).max(80),
    })
    .default({
      bankName: '[NAMA BANK]',
      accountNumber: '[NO. REKENING ADMIN]',
      holderName: '[NAMA PEMILIK REKENING]',
    }),
  /** Batas top up & tarik (task: top up Rp20.000–Rp2.000.000, tarik min Rp50.000). */
  'finance.limits': z
    .object({
      topupMin: rupiah,
      topupMax: rupiah,
      /** Min. tarik pelanggan. */
      withdrawMin: rupiah,
      /** A09 "Min. tarik kurir" / "Min. tarik merchant". */
      withdrawMinCourier: rupiah.default(20_000),
      withdrawMinMerchant: rupiah.default(50_000),
      withdrawMax: rupiah,
      maxOpenTopups: z.number().int().min(1).max(10),
    })
    .refine((v) => v.topupMin <= v.topupMax, {
      message: 'Min. top up harus ≤ maks. top up',
      path: ['topupMin'],
    })
    .refine(
      (v) => Math.max(v.withdrawMin, v.withdrawMinCourier, v.withdrawMinMerchant) <= v.withdrawMax,
      {
        message: 'Min. tarik harus ≤ maks. tarik',
        path: ['withdrawMax'],
      },
    )
    .default({
      topupMin: 20_000,
      topupMax: 2_000_000,
      withdrawMin: 50_000,
      withdrawMinCourier: 20_000,
      withdrawMinMerchant: 50_000,
      withdrawMax: 10_000_000,
      maxOpenTopups: 3,
    }),
  /** A09 "Batas waktu" — berlaku untuk pesanan/pengajuan baru. */
  'operations.timeouts': z
    .object({
      /** Warung harus menerima pesanan dalam … menit, lalu batal otomatis. */
      merchantResponseMinutes: z.number().int().min(1).max(30),
      /** Tawaran ke satu kurir berlaku … detik. */
      offerTimeoutSec: z.number().int().min(5).max(120),
      /** Pencarian kurir kirim barang maksimal … menit. */
      courierSearchMinutes: z.number().int().min(1).max(120),
      /** Batas admin memproses penarikan (jam). */
      withdrawalSlaHours: z.number().int().min(1).max(168),
    })
    .default({
      merchantResponseMinutes: 5,
      offerTimeoutSec: 20,
      courierSearchMinutes: 15,
      withdrawalSlaHours: 24,
    }),
} as const;

export type SettingKey = keyof typeof SETTING_SCHEMAS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTING_SCHEMAS)[K]>;

const CACHE_MS = 30_000;

/** Pengaturan aplikasi (tarif, komisi). Halaman admin & audit di Fase 10. */
@Injectable()
export class SettingsService {
  private cache = new Map<SettingKey, { value: unknown; expiresAt: number }>();

  constructor(private readonly prisma: PrismaService) {}

  async get<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value as SettingValue<K>;
    const row = await this.prisma.setting.findUnique({ where: { key } });
    const parsed = SETTING_SCHEMAS[key].safeParse(row?.value ?? undefined);
    // Nilai DB rusak → pakai default (aplikasi tetap jalan; perbaikan lewat admin).
    const value = (
      parsed.success ? parsed.data : SETTING_SCHEMAS[key].parse(undefined)
    ) as SettingValue<K>;
    this.cache.set(key, { value, expiresAt: Date.now() + CACHE_MS });
    return value;
  }

  /** Untuk halaman admin (A09): nilai efektif + siapa/kapan terakhir mengubah. */
  async all(): Promise<
    { key: SettingKey; value: unknown; updatedAt: Date | null; updatedById: string | null }[]
  > {
    const rows = await this.prisma.setting.findMany();
    const byKey = new Map(rows.map((r) => [r.key, r]));
    return Promise.all(
      (Object.keys(SETTING_SCHEMAS) as SettingKey[]).map(async (key) => ({
        key,
        value: await this.get(key),
        updatedAt: byKey.get(key)?.updatedAt ?? null,
        updatedById: byKey.get(key)?.updatedById ?? null,
      })),
    );
  }

  /** Validasi tanpa menyimpan — melempar ZodError bila tidak valid. */
  validate<K extends SettingKey>(key: K, value: unknown): SettingValue<K> {
    return SETTING_SCHEMAS[key].parse(value) as SettingValue<K>;
  }

  /**
   * Buang entri cache sebuah pengaturan. Dipakai SETELAH transaksi tulis commit: `set()` membuang
   * cache saat transaksi masih terbuka, sehingga pembaca paralel (mis. worker dispatch) bisa
   * mengisi ulang cache dengan nilai LAMA sebelum commit. Invalidasi pasca-commit menutup celah itu.
   */
  invalidate(key: SettingKey): void {
    this.cache.delete(key);
  }

  async set<K extends SettingKey>(
    key: K,
    value: SettingValue<K>,
    actorId: string,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<SettingValue<K>> {
    const parsed = SETTING_SCHEMAS[key].parse(value) as SettingValue<K>;
    await tx.setting.upsert({
      where: { key },
      create: { key, value: parsed, updatedById: actorId },
      update: { value: parsed, updatedById: actorId },
    });
    this.cache.delete(key);
    return parsed;
  }
}
