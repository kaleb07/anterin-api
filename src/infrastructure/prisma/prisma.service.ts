import { Inject, Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { appConfig, type AppConfig } from '@/config/app.config';
import { PrismaClient } from './generated/client';

const CONNECT_ATTEMPTS = 3;

/**
 * Satu-satunya pintu ke database (Neon, koneksi pooled). Modul domain mengaksesnya lewat
 * repository miliknya sendiri, tidak lewat repository modul lain.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnApplicationShutdown {
  constructor(
    @Inject(appConfig.KEY) cfg: AppConfig,
    @InjectPinoLogger(PrismaService.name) private readonly logger: PinoLogger,
  ) {
    super({
      adapter: new PrismaPg({
        connectionString: cfg.databaseUrl,
        // Neon scale-to-zero: beri waktu compute bangun.
        connectionTimeoutMillis: cfg.dbConnectTimeoutMs,
        idleTimeoutMillis: 30_000,
      }),
      // Transaksi interaktif (ledger, status pesanan): bawaan Prisma maxWait 2 dtk/timeout 5 dtk
      // terlalu ketat untuk Neon jarak jauh saat pool sibuk (job latar belakang) → P2028 acak.
      transactionOptions: { maxWait: 5_000, timeout: 15_000 },
    });
  }

  /** Retry ringan saat boot agar cold start Neon tidak menggagalkan startup. */
  async onModuleInit(): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.$connect();
        await this.$queryRaw`SELECT 1`;
        return;
      } catch (err) {
        if (attempt >= CONNECT_ATTEMPTS) throw err;
        this.logger.warn({ attempt }, 'Koneksi database gagal, mencoba lagi');
        await new Promise((r) => setTimeout(r, attempt * 1_000));
      }
    }
  }

  /**
   * Diputus di fase TERAKHIR shutdown, bukan `onModuleDestroy`: worker BullMQ ditutup lebih dulu
   * (QueueShutdownService) dan job yang sedang berjalan masih butuh database. Prisma membuka
   * koneksi baru secara otomatis bila ada kueri setelah `$disconnect`, jadi memutus terlalu awal
   * justru meninggalkan koneksi yatim (terlihat di e2e: koneksi pg setelah Jest teardown).
   */
  async onApplicationShutdown(): Promise<void> {
    await this.$disconnect();
  }

  /** Cek koneksi ringan untuk health check. */
  async ping(): Promise<void> {
    await this.$queryRaw`SELECT 1`;
  }

  /** Pastikan ekstensi PostGIS aktif (dibutuhkan area layanan & pencarian jarak). */
  async postgisVersion(): Promise<string> {
    const rows = await this.$queryRaw<{ version: string }[]>`SELECT postgis_version() AS version`;
    const version = rows[0]?.version;
    if (!version) throw new Error('PostGIS tidak aktif');
    return version;
  }
}
