import { WorkerHost } from '@nestjs/bullmq';
import type { DiscoveryService } from '@nestjs/core';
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

function service(instances: unknown[]): QueueShutdownService {
  const discovery = {
    getProviders: () => instances.map((instance) => ({ instance })),
  } as unknown as DiscoveryService;
  return new QueueShutdownService(discovery);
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
});
