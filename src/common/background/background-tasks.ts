import { type BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';

/**
 * Pekerjaan latar belakang yang sengaja TIDAK ditunggu request (listener event status pekerjaan,
 * notifikasi daftar tunggu area, …). Dilacak di sini agar shutdown bisa menunggunya selesai
 * selagi database, Redis & Socket.IO masih tersambung.
 *
 * Registri per proses (bukan provider) supaya bisa dipanggil dari mana saja tanpa menambah
 * dependensi konstruktor; setiap berkas test Jest punya registri modulnya sendiri.
 */
const pending = new Set<Promise<void>>();

/** Jalankan tanpa menunggu; error sudah ditangani pemanggil/listener dan hanya diredam di sini. */
export function runInBackground(work: Promise<unknown>): void {
  const tracked: Promise<void> = work.then(
    () => undefined,
    () => undefined,
  );
  pending.add(tracked);
  void tracked.finally(() => pending.delete(tracked));
}

/** Jumlah pekerjaan yang masih berjalan (untuk test & log). */
export function pendingBackgroundTasks(): number {
  return pending.size;
}

/**
 * Tunggu semua pekerjaan latar belakang, termasuk yang ditambahkan selama menunggu (mis. listener
 * yang memicu listener lain), paling lama `timeoutMs`. Mengembalikan jumlah yang belum selesai.
 */
export async function drainBackgroundTasks(timeoutMs: number): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (pending.size > 0) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled([...pending]),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, left);
      }),
    ]);
    clearTimeout(timer);
  }
  return pending.size;
}

export const BACKGROUND_DRAIN_TIMEOUT_MS = 10_000;

/**
 * Urutan `app.close()` / SIGTERM di NestJS: onModuleDestroy (worker BullMQ ditutup,
 * QueueShutdownService) → **beforeApplicationShutdown (di sini)** → HTTP & Socket.IO ditutup →
 * onApplicationShutdown (Redis & Prisma diputus). Jadi pekerjaan latar belakang selesai sebelum
 * koneksi yang dibutuhkannya ditutup.
 */
@Injectable()
export class BackgroundTasksDrain implements BeforeApplicationShutdown {
  private readonly logger = new Logger(BackgroundTasksDrain.name);

  async beforeApplicationShutdown(): Promise<void> {
    const left = await drainBackgroundTasks(BACKGROUND_DRAIN_TIMEOUT_MS);
    if (left > 0) {
      this.logger.warn(`${left} pekerjaan latar belakang belum selesai saat shutdown`);
    }
  }
}
