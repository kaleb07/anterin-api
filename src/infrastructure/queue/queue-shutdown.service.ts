import { WorkerHost } from '@nestjs/bullmq';
import {
  Inject,
  Injectable,
  type OnApplicationShutdown,
  type OnModuleDestroy,
} from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import type { BullRedis } from './queue-connection.module';
import { BULL_CONNECTION } from './queue.constants';

/**
 * Tutup semua worker BullMQ di fase `onModuleDestroy` — fase PERTAMA saat `app.close()` /
 * SIGTERM. Bawaan @nestjs/bullmq baru menutup worker di `onApplicationShutdown` (fase terakhir),
 * sementara job terjadwal (sapuan tiap menit) bisa masih berjalan. `Worker.close()` menunggu job
 * aktif selesai, jadi job selesai selagi database & Redis masih tersambung; PrismaService baru
 * memutus koneksi di `onApplicationShutdown`. Menutup dua kali aman (BullMQ mengembalikan proses
 * penutupan yang sama).
 *
 * Koneksi Redis bersama BullMQ tidak ditutup oleh BullMQ, jadi diputus di sini pada fase terakhir —
 * setelah pekerjaan latar belakang (beforeApplicationShutdown) yang mungkin masih menambah job.
 */
@Injectable()
export class QueueShutdownService implements OnModuleDestroy, OnApplicationShutdown {
  constructor(
    private readonly discovery: DiscoveryService,
    @Inject(BULL_CONNECTION) private readonly connection: BullRedis,
  ) {}

  async onModuleDestroy(): Promise<void> {
    const closing = this.discovery
      .getProviders()
      .map((wrapper) => wrapper.instance as unknown)
      .filter((instance): instance is WorkerHost => instance instanceof WorkerHost)
      .map((host) => {
        try {
          return host.worker.close();
        } catch {
          // Worker belum diinisialisasi (mis. gagal saat boot) → tidak ada yang ditutup.
          return Promise.resolve();
        }
      });
    await Promise.allSettled(closing);
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.connection.status === 'end') return;
    await this.connection.quit().catch(() => this.connection.disconnect());
  }
}
