import { WorkerHost } from '@nestjs/bullmq';
import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';

/**
 * Tutup semua worker BullMQ di fase `onModuleDestroy` — fase PERTAMA saat `app.close()` /
 * SIGTERM. Bawaan @nestjs/bullmq baru menutup worker di `onApplicationShutdown` (fase terakhir),
 * sementara job terjadwal (sapuan tiap menit) bisa masih berjalan. `Worker.close()` menunggu job
 * aktif selesai, jadi job selesai selagi database & Redis masih tersambung; PrismaService baru
 * memutus koneksi di `onApplicationShutdown`. Menutup dua kali aman (BullMQ mengembalikan proses
 * penutupan yang sama).
 */
@Injectable()
export class QueueShutdownService implements OnModuleDestroy {
  constructor(private readonly discovery: DiscoveryService) {}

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
}
