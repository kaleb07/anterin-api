import { WorkerHost } from '@nestjs/bullmq';
import type { DiscoveryService } from '@nestjs/core';
import type { BullRedis } from '../queue-connection.module';
import { QueueShutdownService } from '../queue-shutdown.service';

class FakeProcessor extends WorkerHost {
  process(): Promise<void> {
    return Promise.resolve();
  }
}

function host(close?: jest.Mock): FakeProcessor {
  const h = new FakeProcessor();
  if (close) (h as unknown as { _worker: { close: jest.Mock } })._worker = { close };
  return h;
}

function connection(status = 'ready') {
  return {
    status,
    quit: jest.fn().mockResolvedValue('OK'),
    disconnect: jest.fn(),
  };
}

function service(
  instances: unknown[],
  conn: ReturnType<typeof connection> = connection(),
): QueueShutdownService {
  const discovery = {
    getProviders: () => instances.map((instance) => ({ instance })),
  } as unknown as DiscoveryService;
  return new QueueShutdownService(discovery, conn as unknown as BullRedis);
}

describe('QueueShutdownService', () => {
  it('menutup semua worker BullMQ di onModuleDestroy (sebelum Prisma diputus)', async () => {
    const a = jest.fn().mockResolvedValue(undefined);
    const b = jest.fn().mockResolvedValue(undefined);
    await service([host(a), { notAWorker: true }, null, host(b)]).onModuleDestroy();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('worker belum diinisialisasi / gagal ditutup → tidak melempar, worker lain tetap ditutup', async () => {
    const failing = jest.fn().mockRejectedValue(new Error('redis putus'));
    const ok = jest.fn().mockResolvedValue(undefined);
    await expect(
      service([host(), host(failing), host(ok)]).onModuleDestroy(),
    ).resolves.toBeUndefined();
    expect(failing).toHaveBeenCalled();
    expect(ok).toHaveBeenCalled();
  });

  it('koneksi Redis bersama BullMQ diputus di onApplicationShutdown', async () => {
    const conn = connection();
    await service([], conn).onApplicationShutdown();
    expect(conn.quit).toHaveBeenCalledTimes(1);
  });

  it('quit gagal → disconnect paksa; koneksi sudah berakhir → tidak disentuh', async () => {
    const failing = connection();
    failing.quit.mockRejectedValue(new Error('Connection is closed.'));
    await service([], failing).onApplicationShutdown();
    expect(failing.disconnect).toHaveBeenCalledTimes(1);

    const ended = connection('end');
    await service([], ended).onApplicationShutdown();
    expect(ended.quit).not.toHaveBeenCalled();
  });
});
