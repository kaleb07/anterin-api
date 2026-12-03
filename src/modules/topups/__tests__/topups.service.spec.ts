import { AppException } from '@/common/exceptions/app.exception';
import type { MailService } from '@/infrastructure/mail/mail.service';
import type {
  TopupRejection,
  TopupRequest,
  UploadedAsset,
} from '@/infrastructure/prisma/generated/client';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { AuditService } from '@/modules/audit/audit.service';
import type { LedgerService } from '@/modules/ledger/ledger.service';
import type { NotificationsService } from '@/modules/notifications/notifications.service';
import type { SettingsService } from '@/modules/settings/settings.service';
import type { UploadsService } from '@/modules/uploads/uploads.service';
import type { UsersService } from '@/modules/users/users.service';
import type { Queue } from 'bullmq';
import {
  TOPUP_MAX_REJECTIONS,
  TOPUP_REUPLOAD_WINDOW_MS,
  TopupsService,
  reuploadDeadline,
  reviewerDisplayName,
} from '../topups.service';

const HOUR = 60 * 60 * 1000;
const CUSTOMER = 'cust1';
const ADMIN = 'admin1';
const PROOF = { publicId: 'x', senderName: 'Sinta Rahma', senderBank: 'BCA' };

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

/** Pencocok `where` Prisma sederhana: kesamaan, `in`, `not`, `lt`, `gt`, `lte`. */
function matches(row: Row, where: Where = {}): boolean {
  return Object.entries(where).every(([k, cond]) => {
    const v = row[k];
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as Record<string, unknown>;
      const num = (x: unknown) => (x instanceof Date ? x.getTime() : (x as number));
      if ('in' in c && !(c.in as unknown[]).includes(v)) return false;
      if ('not' in c && v === c.not) return false;
      if ('lt' in c && !(v !== null && num(v) < num(c.lt))) return false;
      if ('gt' in c && !(v !== null && num(v) > num(c.gt))) return false;
      if ('lte' in c && !(v !== null && num(v) <= num(c.lte))) return false;
      return true;
    }
    return v === cond;
  });
}

class P2002 extends Error {
  override name = 'PrismaClientKnownRequestError';
  code = 'P2002';
}

const OPEN = ['AWAITING_TRANSFER', 'AWAITING_REVIEW'];

/** Prisma in-memory untuk topup_requests + topup_rejections, termasuk indeks unik parsial nominal. */
class FakePrisma {
  topups: TopupRequest[] = [];
  rejections: TopupRejection[] = [];
  assets = new Map<string, UploadedAsset>();
  users = [{ id: ADMIN, name: 'Rina Admin' }];

  private withProof(t: TopupRequest, include?: Row) {
    if (!include) return t;
    const proof = (t.proofAssetId && this.assets.get(t.proofAssetId)) || null;
    const out: Row = { ...t, proof };
    if (include.rejections) {
      out.rejections = this.rejections
        .filter((r) => r.topupId === t.id)
        .sort((a, b) => a.reviewedAt.getTime() - b.reviewedAt.getTime())
        .map((r) => ({ ...r, proof: (r.proofAssetId && this.assets.get(r.proofAssetId)) || null }));
    }
    return out;
  }

  topupRequest = {
    findFirst: ({ where, include }: { where: Where; include?: Row }) =>
      Promise.resolve(
        (() => {
          const t = this.topups.find((r) => matches(r as unknown as Row, where));
          return t ? this.withProof(t, include) : null;
        })(),
      ),
    findUnique: ({ where, include }: { where: Where; include?: Row }) =>
      this.topupRequest.findFirst({ where, include }),
    findMany: ({ where, include }: { where: Where; include?: Row }) =>
      Promise.resolve(
        this.topups
          .filter((r) => matches(r as unknown as Row, where))
          .map((t) => this.withProof(t, include)),
      ),
    count: ({ where }: { where: Where }) =>
      Promise.resolve(this.topups.filter((r) => matches(r as unknown as Row, where)).length),
    updateMany: ({ where, data }: { where: Where; data: Row }) => {
      const hits = this.topups.filter((r) => matches(r as unknown as Row, where));
      for (const t of hits) {
        const next = { ...t } as Row;
        for (const [k, v] of Object.entries(data)) {
          next[k] =
            v && typeof v === 'object' && 'increment' in v
              ? (next[k] as number) + (v as { increment: number }).increment
              : v;
        }
        const clash = this.topups.some(
          (o) =>
            o.id !== t.id &&
            OPEN.includes(o.status) &&
            OPEN.includes(next.status as string) &&
            o.totalAmount === next.totalAmount,
        );
        if (clash) return Promise.reject(new P2002('topup_requests_open_total_unique'));
        Object.assign(t, next);
      }
      return Promise.resolve({ count: hits.length });
    },
  };

  topupRejection = {
    create: ({ data }: { data: Row }) => {
      const row = { id: `rj${this.rejections.length}`, createdAt: new Date(), ...data };
      this.rejections.push(row as unknown as TopupRejection);
      return Promise.resolve(row);
    },
    findMany: ({ where }: { where: Where }) =>
      Promise.resolve(
        this.rejections
          .filter((r) => matches(r as unknown as Row, where))
          .map((r) => ({ topup: { code: this.topups.find((t) => t.id === r.topupId)!.code } })),
      ),
  };

  user = {
    findMany: ({ where }: { where: { id: { in: string[] } } }) =>
      Promise.resolve(this.users.filter((u) => where.id.in.includes(u.id))),
  };

  $transaction<T>(fn: (tx: this) => Promise<T>): Promise<T> {
    return fn(this);
  }
}

function setup() {
  const prisma = new FakePrisma();
  let seq = 0;
  const uploads = {
    verify: jest.fn((ownerId: string) => {
      const asset = {
        id: `asset${++seq}`,
        ownerId,
        purpose: 'TOPUP_PROOF',
        publicId: `antarin/test/private/topup_proof/${ownerId}/p${seq}`,
        deliveryType: 'authenticated',
        status: 'PENDING',
        format: 'jpg',
      } as UploadedAsset;
      prisma.assets.set(asset.id, asset);
      return Promise.resolve({ asset, resource: { etag: `etag${seq}`, format: 'jpg' } });
    }),
    markAttached: jest.fn().mockResolvedValue({}),
    privateUrl: jest.fn((a: UploadedAsset | null) => (a ? `https://signed.example/${a.id}` : null)),
  };
  const credited = new Map<string, number>();
  const ledger = {
    post: jest.fn((input: { idempotencyKey: string; lines: { credit?: number }[] }) => {
      if (!credited.has(input.idempotencyKey)) {
        credited.set(input.idempotencyKey, input.lines.find((l) => l.credit)?.credit ?? 0);
      }
      return Promise.resolve({});
    }),
    balances: jest.fn(() =>
      Promise.resolve({ available: [...credited.values()].reduce((a, b) => a + b, 0), held: 0 }),
    ),
  };
  const settings = {
    get: jest.fn((key: string) =>
      Promise.resolve(
        key === 'finance.adminBank'
          ? { bankName: 'BCA', accountNumber: '123', holderName: 'PT Antarin' }
          : { topupMin: 20_000, topupMax: 2_000_000, maxOpenTopups: 3 },
      ),
    ),
  };
  const users = {
    findById: jest.fn(() => Promise.resolve({ id: CUSTOMER, name: 'Sinta', email: 's@x.id' })),
  };
  const notifications = {
    notify: jest.fn().mockResolvedValue({}),
    notifyAdmins: jest.fn().mockResolvedValue(undefined),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const mail = { enqueue: jest.fn().mockResolvedValue(undefined) };
  const queue = { add: jest.fn().mockResolvedValue({}) };
  const service = new TopupsService(
    prisma as unknown as PrismaService,
    ledger as unknown as LedgerService,
    settings as unknown as SettingsService,
    uploads as unknown as UploadsService,
    users as unknown as UsersService,
    notifications as unknown as NotificationsService,
    audit as unknown as AuditService,
    mail as unknown as MailService,
    queue as unknown as Queue<{ topupId: string }>,
  );

  let n = 0;
  const addTopup = (over: Partial<TopupRequest> = {}): TopupRequest => {
    n += 1;
    const t: TopupRequest = {
      id: `topup${n}`,
      code: `TU-2611000${n}`,
      userId: CUSTOMER,
      amount: 50_000,
      uniqueCode: 123,
      totalAmount: 50_123,
      status: 'AWAITING_TRANSFER',
      expiresAt: new Date(Date.now() + 20 * HOUR),
      proofAssetId: null,
      proofEtag: null,
      senderName: null,
      senderBank: null,
      proofSubmittedAt: null,
      reviewedById: null,
      reviewedAt: null,
      rejectReason: null,
      rejectionCount: 0,
      createdAt: new Date(Date.now() - 5 * HOUR),
      updatedAt: new Date(),
      ...over,
    };
    prisma.topups.push(t);
    return t;
  };
  /** Top up yang sudah ditolak `hoursAgo` jam lalu. */
  const rejected = (hoursAgo: number, rejectionCount = 1, over: Partial<TopupRequest> = {}) =>
    addTopup({
      status: 'REJECTED',
      expiresAt: new Date(Date.now() - 2 * HOUR), // batas transfer awal tidak relevan untuk unggah ulang
      proofAssetId: null,
      senderName: 'Sinta',
      senderBank: 'BRI',
      proofSubmittedAt: new Date(Date.now() - (hoursAgo + 1) * HOUR),
      reviewedById: ADMIN,
      reviewedAt: new Date(Date.now() - hoursAgo * HOUR),
      rejectReason: 'Nominal tidak sesuai.',
      rejectionCount,
      ...over,
    });

  return { service, prisma, uploads, ledger, notifications, credited, addTopup, rejected };
}

async function failure(
  p: Promise<unknown>,
): Promise<{ code: string; status: number; details: unknown }> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppException)
      return { code: e.code, status: e.getStatus(), details: e.details };
    throw e;
  }
  throw new Error('seharusnya gagal');
}

describe('reuploadDeadline / reviewerDisplayName', () => {
  const now = Date.now();
  const base = { status: 'REJECTED' as const, reviewedAt: new Date(now - HOUR), rejectionCount: 1 };

  it('REJECTED dalam 24 jam & < maks. penolakan → batas = ditolak + 24 jam', () => {
    expect(reuploadDeadline(base, now)?.getTime()).toBe(
      base.reviewedAt.getTime() + TOPUP_REUPLOAD_WINDOW_MS,
    );
  });

  it('null bila lewat 24 jam, sudah maks. penolakan, atau bukan REJECTED', () => {
    expect(reuploadDeadline({ ...base, reviewedAt: new Date(now - 24 * HOUR) }, now)).toBeNull();
    expect(reuploadDeadline({ ...base, rejectionCount: TOPUP_MAX_REJECTIONS }, now)).toBeNull();
    expect(reuploadDeadline({ ...base, status: 'AWAITING_REVIEW' }, now)).toBeNull();
    expect(reuploadDeadline({ ...base, reviewedAt: null }, now)).toBeNull();
  });

  it('nama peninjau: nama depan + "Admin"', () => {
    expect(reviewerDisplayName('Rina Admin')).toBe('Rina Admin');
    expect(reviewerDisplayName('  Budi   Santoso ')).toBe('Budi Admin');
    expect(reviewerDisplayName('admin')).toBe('Admin');
    expect(reviewerDisplayName(null)).toBe('Admin');
  });
});

describe('TopupsService – unggah ulang bukti (11i)', () => {
  it('dalam 24 jam sejak ditolak → AWAITING_REVIEW, bukti & pengirim baru, keputusan lama dikosongkan', async () => {
    const { service, prisma, uploads, notifications, rejected } = setup();
    const t = rejected(3);

    const res = await service.submitProof(CUSTOMER, t.id, PROOF);

    expect(uploads.verify).toHaveBeenCalledWith(CUSTOMER, 'TOPUP_PROOF', 'x');
    expect(uploads.markAttached).toHaveBeenCalledTimes(1);
    const row = prisma.topups[0];
    expect(row).toMatchObject({
      status: 'AWAITING_REVIEW',
      proofAssetId: 'asset1',
      proofEtag: 'etag1',
      senderName: 'Sinta Rahma',
      senderBank: 'BCA',
      reviewedAt: null,
      reviewedById: null,
      rejectReason: null,
      rejectionCount: 1,
    });
    expect(row.proofSubmittedAt!.getTime()).toBeGreaterThan(Date.now() - 5_000);
    expect(res).toMatchObject({
      status: 'AWAITING_REVIEW',
      rejectionCount: 1,
      reviewerName: null,
      reuploadDeadline: null,
      proofUrl: 'https://signed.example/asset1',
    });
    expect(notifications.notify).toHaveBeenCalledWith(
      CUSTOMER,
      expect.objectContaining({ type: 'wallet.topup_review' }),
    );
  });

  it('lewat 24 jam sejak ditolak → 409 REUPLOAD_WINDOW_PASSED, berkas tidak diverifikasi', async () => {
    const { service, uploads, rejected } = setup();
    const t = rejected(25);
    expect(await failure(service.submitProof(CUSTOMER, t.id, PROOF))).toEqual({
      code: 'TOPUP_INVALID_STATE',
      status: 409,
      details: { reason: 'REUPLOAD_WINDOW_PASSED' },
    });
    expect(uploads.verify).not.toHaveBeenCalled();
  });

  it('sudah ditolak 3 kali → 409 REUPLOAD_LIMIT (hubungi admin)', async () => {
    const { service, rejected } = setup();
    const t = rejected(1, TOPUP_MAX_REJECTIONS);
    const err = await failure(service.submitProof(CUSTOMER, t.id, PROOF));
    expect(err).toMatchObject({ status: 409, details: { reason: 'REUPLOAD_LIMIT' } });
  });

  it('nominal transfer sudah dipakai top up terbuka lain → 409 TOTAL_AMOUNT_IN_USE (bukan 500)', async () => {
    const { service, prisma, uploads, addTopup, rejected } = setup();
    const t = rejected(1);
    addTopup({ userId: 'other', status: 'AWAITING_TRANSFER', totalAmount: t.totalAmount });
    const err = await failure(service.submitProof(CUSTOMER, t.id, PROOF));
    expect(err).toMatchObject({ status: 409, details: { reason: 'TOTAL_AMOUNT_IN_USE' } });
    expect(uploads.verify).not.toHaveBeenCalled();
    expect(prisma.topups[0].status).toBe('REJECTED');
  });

  it('balapan: nominal terpakai setelah pengecekan awal → P2002 indeks parsial dipetakan ke 409', async () => {
    const { service, prisma, uploads, addTopup, rejected } = setup();
    const t = rejected(1);
    const verify = uploads.verify.getMockImplementation()!;
    uploads.verify.mockImplementationOnce((owner: string) => {
      addTopup({ userId: 'other', status: 'AWAITING_TRANSFER', totalAmount: t.totalAmount });
      return verify(owner);
    });
    const err = await failure(service.submitProof(CUSTOMER, t.id, PROOF));
    expect(err).toMatchObject({ status: 409, details: { reason: 'TOTAL_AMOUNT_IN_USE' } });
    expect(prisma.topups[0].status).toBe('REJECTED');
  });

  it('unggah ulang tidak dibatasi maxOpenTopups (top up sudah ada)', async () => {
    const { service, addTopup, rejected } = setup();
    for (let i = 0; i < 3; i++)
      addTopup({ totalAmount: 60_000 + i, uniqueCode: 1, amount: 59_999 + i });
    const t = rejected(1);
    await expect(service.submitProof(CUSTOMER, t.id, PROOF)).resolves.toMatchObject({
      status: 'AWAITING_REVIEW',
    });
  });

  it('bukan pemilik → 404', async () => {
    const { service, rejected } = setup();
    const t = rejected(1);
    await expect(service.submitProof('someone-else', t.id, PROOF)).rejects.toThrow('Not Found');
  });

  it('status lain (APPROVED / AWAITING_REVIEW) tetap tidak bisa dikirimi bukti', async () => {
    const { service, addTopup } = setup();
    const a = addTopup({ status: 'APPROVED' });
    const b = addTopup({ status: 'AWAITING_REVIEW', totalAmount: 70_123, amount: 70_000 });
    for (const t of [a, b]) {
      expect(await failure(service.submitProof(CUSTOMER, t.id, PROOF))).toEqual({
        code: 'TOPUP_INVALID_STATE',
        status: 409,
        details: null,
      });
    }
  });

  it('siklus kirim → tolak → unggah ulang → tolak → unggah ulang → setujui: saldo masuk sekali', async () => {
    const { service, prisma, ledger, credited, addTopup } = setup();
    const t = addTopup();

    await service.submitProof(CUSTOMER, t.id, PROOF);
    const r1 = await service.reject(ADMIN, t.id, 'Bukti buram.');
    expect(r1).toMatchObject({ status: 'REJECTED', rejectionCount: 1, reviewerName: 'Rina Admin' });
    expect(r1.reuploadDeadline).not.toBeNull();

    await service.submitProof(CUSTOMER, t.id, PROOF);
    await service.reject(ADMIN, t.id, 'Nama pengirim beda.');
    await service.submitProof(CUSTOMER, t.id, PROOF);

    const ok = await service.approve(ADMIN, t.id);
    expect(ok.status).toBe('APPROVED');
    expect(ok.rejectionCount).toBe(2);
    expect(ok.proofUrl).toBe('https://signed.example/asset3');
    // Riwayat: bukti lama tetap bisa dilihat admin.
    expect(ok.rejections.map((x) => [x.reason, x.proofUrl, x.reviewerName])).toEqual([
      ['Bukti buram.', 'https://signed.example/asset1', 'Rina Admin'],
      ['Nama pengirim beda.', 'https://signed.example/asset2', 'Rina Admin'],
    ]);
    expect(prisma.rejections).toHaveLength(2);

    expect(await failure(service.approve(ADMIN, t.id))).toMatchObject({ status: 409 });
    expect(ledger.post).toHaveBeenCalledTimes(1);
    expect([...credited.values()]).toEqual([t.totalAmount]);
  });

  it('penolakan ke-3 menutup unggah ulang', async () => {
    const { service, rejected } = setup();
    const t = rejected(1, 2);
    await service.submitProof(CUSTOMER, t.id, PROOF);
    const r = await service.reject(ADMIN, t.id, 'Tetap tidak sesuai.');
    expect(r).toMatchObject({ rejectionCount: 3, reuploadDeadline: null });
    expect(await failure(service.submitProof(CUSTOMER, t.id, PROOF))).toMatchObject({
      details: { reason: 'REUPLOAD_LIMIT' },
    });
  });

  it('bukti yang sudah diganti tetap terdeteksi bila dipakai top up lain', async () => {
    const { service, prisma, addTopup, rejected } = setup();
    const a = rejected(1, 1, { code: 'TU-A', proofEtag: 'same' });
    prisma.rejections.push({
      id: 'old',
      topupId: a.id,
      reason: 'x',
      reviewedById: ADMIN,
      reviewedAt: a.reviewedAt!,
      proofAssetId: null,
      proofEtag: 'same',
      senderName: null,
      senderBank: null,
      proofSubmittedAt: null,
      createdAt: new Date(),
    });
    a.proofEtag = 'new'; // a sudah unggah ulang bukti lain
    const b = addTopup({ status: 'AWAITING_REVIEW', proofEtag: 'same', totalAmount: 80_123 });
    const detail = await service.adminGet(b.id);
    expect(detail).toMatchObject({ proofDuplicate: true, duplicateOf: ['TU-A'] });
  });
});

describe('TopupsService – respons pelanggan', () => {
  it('proofUrl (signed, pemilik) + reviewerName + rejectionCount + reuploadDeadline', async () => {
    const { service, prisma, rejected } = setup();
    prisma.assets.set('assetX', { id: 'assetX', format: 'png' } as UploadedAsset);
    const t = rejected(2, 1, { proofAssetId: 'assetX' });
    const res = await service.getMine(CUSTOMER, t.id);
    expect(res).toMatchObject({
      proofUrl: 'https://signed.example/assetX',
      reviewerName: 'Rina Admin',
      rejectionCount: 1,
      rejectReason: 'Nominal tidak sesuai.',
    });
    expect(res.reuploadDeadline?.getTime()).toBe(
      t.reviewedAt!.getTime() + TOPUP_REUPLOAD_WINDOW_MS,
    );

    const list = await service.listMine(CUSTOMER);
    expect(list[0]).toMatchObject({ reviewerName: 'Rina Admin', proofUrl: expect.any(String) });
  });

  it('tanpa bukti / belum ditinjau → proofUrl & reviewerName null', async () => {
    const { service, addTopup } = setup();
    const t = addTopup();
    expect(await service.getMine(CUSTOMER, t.id)).toMatchObject({
      proofUrl: null,
      reviewerName: null,
      rejectionCount: 0,
      reuploadDeadline: null,
    });
  });
});

describe('TopupsService – kedaluwarsa', () => {
  it('job & sapuan hanya menyentuh AWAITING_TRANSFER; REJECTED / AWAITING_REVIEW tidak pernah EXPIRED', async () => {
    const { service, prisma, addTopup, rejected } = setup();
    const past = new Date(Date.now() - HOUR);
    const rej = rejected(30, 1, { expiresAt: past });
    const review = addTopup({ status: 'AWAITING_REVIEW', expiresAt: past, totalAmount: 90_123 });
    const waiting = addTopup({ expiresAt: past, totalAmount: 91_123 });

    expect(await service.expire(rej.id)).toBe(false);
    expect(await service.expire(review.id)).toBe(false);
    expect(await service.expireOverdue()).toBe(1);
    expect(prisma.topups.map((t) => [t.id, t.status])).toEqual([
      [rej.id, 'REJECTED'],
      [review.id, 'AWAITING_REVIEW'],
      [waiting.id, 'EXPIRED'],
    ]);
  });
});
