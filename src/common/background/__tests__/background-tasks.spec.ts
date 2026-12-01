import {
  BackgroundTasksDrain,
  drainBackgroundTasks,
  pendingBackgroundTasks,
  runInBackground,
} from '../background-tasks';

function deferred() {
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('background tasks', () => {
  afterEach(async () => {
    await drainBackgroundTasks(1_000);
  });

  it('dilacak sampai selesai; drain menunggu, termasuk pekerjaan yang ditambah saat menunggu', async () => {
    const first = deferred();
    const second = deferred();
    runInBackground(first.promise.then(() => runInBackground(second.promise)));
    expect(pendingBackgroundTasks()).toBe(1);

    const drained = drainBackgroundTasks(5_000);
    first.resolve();
    await Promise.resolve();
    second.resolve();
    await expect(drained).resolves.toBe(0);
    expect(pendingBackgroundTasks()).toBe(0);
  });

  it('pekerjaan gagal tidak menjadi unhandled rejection dan tetap dilepas', async () => {
    const d = deferred();
    runInBackground(d.promise);
    d.reject(new Error('gagal'));
    await expect(drainBackgroundTasks(1_000)).resolves.toBe(0);
  });

  it('batas waktu: drain berhenti & melaporkan sisa', async () => {
    const stuck = deferred();
    runInBackground(stuck.promise);
    await expect(drainBackgroundTasks(20)).resolves.toBe(1);
    stuck.resolve();
  });

  it('BackgroundTasksDrain menguras di beforeApplicationShutdown', async () => {
    const d = deferred();
    runInBackground(d.promise);
    const shutdown = new BackgroundTasksDrain().beforeApplicationShutdown();
    d.resolve();
    await shutdown;
    expect(pendingBackgroundTasks()).toBe(0);
  });
});
