import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { TopupsService } from '@/modules/topups/topups.service';
import { registerAndVerify } from '../utils/auth-helpers';
import { createTestApp } from '../utils/create-test-app';
import {
  type Ctx,
  type RegisteredPartner,
  activeMerchant,
  createAdmin,
  fakeUpload,
  SETUP_TIMEOUT_MS,
} from '../utils/partner-helpers';

interface Topup {
  id: string;
  code: string;
  amount: number;
  uniqueCode: number;
  totalAmount: number;
  status: string;
}

describe('Saldo: top up, tarik saldo, ledger (e2e)', () => {
  let ctx: Ctx;
  let admin: string;
  let merchant: RegisteredPartner;
  const http = () => request(ctx.app.getHttpServer());
  const prisma = () => ctx.app.get(PrismaService);

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await createAdmin(ctx);
    merchant = await activeMerchant(ctx, admin);
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    await ctx?.app.close();
  });

  async function customer(prefix = 'saldo') {
    const { email, login } = await registerAndVerify(http, ctx.mail, prefix);
    return {
      email,
      id: login.body.user.id as string,
      token: `Bearer ${login.body.accessToken as string}`,
    };
  }

  const createTopup = (token: string, amount: number, key = randomUUID()) =>
    http()
      .post('/api/v1/wallet/topups')
      .set('Authorization', token)
      .set('Idempotency-Key', key)
      .send({ amount });

  async function submitProof(token: string, topupId: string, etag?: string) {
    const publicId = await fakeUpload(
      ctx,
      () =>
        http()
          .post('/api/v1/uploads/signature')
          .set('Authorization', token)
          .send({ purpose: 'TOPUP_PROOF' }),
      { etag },
    );
    return http()
      .post(`/api/v1/wallet/topups/${topupId}/proof`)
      .set('Authorization', token)
      .send({ publicId, senderName: 'Pengguna Uji', senderBank: 'BCA' });
  }

  /** Top up yang sudah disetujui admin → saldo tersedia = totalAmount. */
  async function fund(token: string, amount: number): Promise<Topup> {
    const t = (await createTopup(token, amount).expect(201)).body as Topup;
    await submitProof(token, t.id).then((r) => expect(r.status).toBe(200));
    await http()
      .post(`/api/v1/admin/topups/${t.id}/approve`)
      .set('Authorization', admin)
      .expect(200);
    return t;
  }

  const wallet = async (token: string) =>
    (await http().get('/api/v1/wallet').set('Authorization', token).expect(200)).body as {
      available: number;
      held: number;
      openTopups: Topup[];
      openWithdrawals: { id: string }[];
    };

  const addBank = (token: string, accountNumber = '1234567890') =>
    http()
      .post('/api/v1/me/bank-accounts')
      .set('Authorization', token)
      .send({ bank: 'BCA', accountNumber })
      .expect(201);

  const withdraw = (token: string, amount: number, key = randomUUID()) =>
    http()
      .post('/api/v1/wallet/withdrawals')
      .set('Authorization', token)
      .set('Idempotency-Key', key)
      .send({ amount });

  describe('top up', () => {
    it('validasi nominal, kode unik 3 digit, tujuan rekening admin, batas 24 jam', async () => {
      const c = await customer();
      const low = await createTopup(c.token, 19_999).expect(400);
      expect(low.body.details).toEqual([expect.objectContaining({ field: 'amount' })]);
      await createTopup(c.token, 2_000_001).expect(400);

      const r = await createTopup(c.token, 100_000).expect(201);
      const t = r.body as Topup & { expiresAt: string; destination: { accountNumber: string } };
      expect(t.code).toMatch(/^TU-\d{8}$/);
      expect(t.uniqueCode).toBeGreaterThanOrEqual(1);
      expect(t.uniqueCode).toBeLessThanOrEqual(999);
      expect(t.totalAmount).toBe(100_000 + t.uniqueCode);
      expect(t.status).toBe('AWAITING_TRANSFER');
      expect(t.destination.accountNumber).toBeTruthy();
      const ttl = new Date(t.expiresAt).getTime() - Date.now();
      expect(ttl).toBeGreaterThan(23.9 * 3600_000);
      expect(ttl).toBeLessThanOrEqual(24 * 3600_000);
    });

    it('Idempotency-Key: wajib; ulangan sama → respons sama; isi beda → 409', async () => {
      const c = await customer();
      const missing = await http()
        .post('/api/v1/wallet/topups')
        .set('Authorization', c.token)
        .send({ amount: 50_000 })
        .expect(400);
      expect(missing.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

      const key = randomUUID();
      const first = await createTopup(c.token, 50_000, key).expect(201);
      const again = await createTopup(c.token, 50_000, key).expect(201);
      expect(again.body.id).toBe(first.body.id);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(await prisma().topupRequest.count({ where: { userId: c.id } })).toBe(1);

      const conflict = await createTopup(c.token, 60_000, key).expect(409);
      expect(conflict.body.code).toBe('IDEMPOTENCY_CONFLICT');
    });

    it('maks. 3 top up terbuka; batal membebaskan slot', async () => {
      const c = await customer();
      const ids: string[] = [];
      for (let i = 0; i < 3; i++)
        ids.push((await createTopup(c.token, 20_000).expect(201)).body.id);
      const limited = await createTopup(c.token, 20_000).expect(409);
      expect(limited.body.code).toBe('TOPUP_LIMIT');

      const cancelled = await http()
        .post(`/api/v1/wallet/topups/${ids[0]}/cancel`)
        .set('Authorization', c.token)
        .expect(200);
      expect(cancelled.body.status).toBe('CANCELLED');
      await createTopup(c.token, 20_000).expect(201);
    });

    it('alur penuh: bukti → admin setujui → saldo bertambah lewat jurnal + email', async () => {
      const c = await customer();
      const t = (await createTopup(c.token, 100_000).expect(201)).body as Topup;
      const proof = await submitProof(c.token, t.id);
      expect(proof.status).toBe(200);
      expect(proof.body.status).toBe('AWAITING_REVIEW');
      // Top up berbukti tidak bisa dibatalkan / dikirimi bukti lagi
      await http()
        .post(`/api/v1/wallet/topups/${t.id}/cancel`)
        .set('Authorization', c.token)
        .expect(409);

      const detail = await http()
        .get(`/api/v1/admin/topups/${t.id}`)
        .set('Authorization', admin)
        .expect(200);
      expect(detail.body).toMatchObject({
        currentBalance: 0,
        balanceAfterApproval: t.totalAmount,
        proofDuplicate: false,
        user: { id: c.id },
      });
      expect(detail.body.proofUrl).toEqual(expect.any(String));

      const queue = await http()
        .get('/api/v1/admin/topups?limit=100')
        .set('Authorization', admin)
        .expect(200);
      expect((queue.body.items as { id: string }[]).map((i) => i.id)).toContain(t.id);

      const approved = await http()
        .post(`/api/v1/admin/topups/${t.id}/approve`)
        .set('Authorization', admin)
        .expect(200);
      expect(approved.body.status).toBe('APPROVED');
      expect(await wallet(c.token)).toMatchObject({ available: t.totalAmount, held: 0 });

      // Setujui dua kali → ditolak, saldo tidak dobel
      const twice = await http()
        .post(`/api/v1/admin/topups/${t.id}/approve`)
        .set('Authorization', admin)
        .expect(409);
      expect(twice.body.code).toBe('TOPUP_INVALID_STATE');
      expect((await wallet(c.token)).available).toBe(t.totalAmount);

      const entries = await prisma().journalEntry.findMany({
        where: { referenceId: t.id },
        include: { lines: true },
      });
      expect(entries).toHaveLength(1);
      expect(entries[0].type).toBe('TOPUP_APPROVED');
      const sum = (k: 'debit' | 'credit') => entries[0].lines.reduce((s, l) => s + l[k], 0);
      expect(sum('debit')).toBe(sum('credit'));

      const audit = await prisma().auditLog.findFirst({
        where: { entityId: t.id, action: 'topup.approve' },
      });
      expect(audit).not.toBeNull();
      await ctx.mail.waitFor(c.email, 'wallet.topup_approved');
    });

    it('bukti sama dipakai ulang → admin melihat tanda duplikat; tolak dengan alasan', async () => {
      const a = await customer();
      const b = await customer();
      const etag = `etag-${randomUUID()}`;
      const ta = (await createTopup(a.token, 30_000).expect(201)).body as Topup;
      const tb = (await createTopup(b.token, 30_000).expect(201)).body as Topup;
      expect((await submitProof(a.token, ta.id, etag)).status).toBe(200);
      expect((await submitProof(b.token, tb.id, etag)).status).toBe(200);

      const detail = await http()
        .get(`/api/v1/admin/topups/${tb.id}`)
        .set('Authorization', admin)
        .expect(200);
      expect(detail.body.proofDuplicate).toBe(true);
      expect(detail.body.duplicateOf).toEqual([ta.code]);

      await http()
        .post(`/api/v1/admin/topups/${tb.id}/reject`)
        .set('Authorization', admin)
        .send({ reason: 'Bukti sama dengan top up lain.' })
        .expect(200);
      const mine = await http()
        .get(`/api/v1/wallet/topups/${tb.id}`)
        .set('Authorization', b.token)
        .expect(200);
      expect(mine.body).toMatchObject({
        status: 'REJECTED',
        rejectReason: 'Bukti sama dengan top up lain.',
      });
      expect((await wallet(b.token)).available).toBe(0);
      await ctx.mail.waitFor(b.email, 'wallet.topup_rejected');
    });

    it('kedaluwarsa 24 jam: belum ada bukti → EXPIRED, bukti ditolak', async () => {
      const c = await customer();
      const t = (await createTopup(c.token, 25_000).expect(201)).body as Topup;
      await prisma().topupRequest.update({
        where: { id: t.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      expect(await ctx.app.get(TopupsService).expire(t.id)).toBe(true);
      const r = await http()
        .get(`/api/v1/wallet/topups/${t.id}`)
        .set('Authorization', c.token)
        .expect(200);
      expect(r.body.status).toBe('EXPIRED');
      expect((await submitProof(c.token, t.id)).status).toBe(409);
    });

    it('unggah ulang bukti setelah ditolak (11i): batas 24 jam, riwayat admin, saldo masuk sekali', async () => {
      const c = await customer();
      const t = (await createTopup(c.token, 40_000).expect(201)).body as Topup;
      expect((await submitProof(c.token, t.id)).status).toBe(200);
      const reject = (reason: string) =>
        http()
          .post(`/api/v1/admin/topups/${t.id}/reject`)
          .set('Authorization', admin)
          .send({ reason })
          .expect(200);
      const mine = async () =>
        (
          await http()
            .get(`/api/v1/wallet/topups/${t.id}`)
            .set('Authorization', c.token)
            .expect(200)
        ).body as Record<string, unknown>;

      await reject('Bukti transfer buram.');
      expect(await mine()).toMatchObject({
        status: 'REJECTED',
        rejectReason: 'Bukti transfer buram.',
        rejectionCount: 1,
        reviewerName: expect.stringMatching(/Admin$/),
        reuploadDeadline: expect.any(String),
        proofUrl: expect.any(String),
      });

      const again = await submitProof(c.token, t.id);
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({
        status: 'AWAITING_REVIEW',
        rejectReason: null,
        reviewedAt: null,
        reviewerName: null,
        rejectionCount: 1,
        proofUrl: expect.any(String),
      });
      const detail = await http()
        .get(`/api/v1/admin/topups/${t.id}`)
        .set('Authorization', admin)
        .expect(200);
      expect(detail.body.rejections).toHaveLength(1);
      expect(detail.body.rejections[0]).toMatchObject({
        reason: 'Bukti transfer buram.',
        proofUrl: expect.any(String),
      });
      expect(detail.body.rejections[0].proofUrl).not.toBe(detail.body.proofUrl);

      // Tolak lagi lalu lewati jendela 24 jam → 409.
      await reject('Nama pengirim tidak sesuai.');
      await prisma().topupRequest.update({
        where: { id: t.id },
        data: { reviewedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
      });
      const late = await submitProof(c.token, t.id);
      expect(late.status).toBe(409);
      expect(late.body).toMatchObject({
        code: 'TOPUP_INVALID_STATE',
        details: { reason: 'REUPLOAD_WINDOW_PASSED' },
      });

      await prisma().topupRequest.update({
        where: { id: t.id },
        data: { reviewedAt: new Date() },
      });
      expect((await submitProof(c.token, t.id)).status).toBe(200);
      await http()
        .post(`/api/v1/admin/topups/${t.id}/approve`)
        .set('Authorization', admin)
        .expect(200);
      await http()
        .post(`/api/v1/admin/topups/${t.id}/approve`)
        .set('Authorization', admin)
        .expect(409);
      expect((await wallet(c.token)).available).toBe(t.totalAmount);
      expect(await prisma().journalEntry.count({ where: { referenceId: t.id } })).toBe(1);
      expect(await prisma().topupRejection.count({ where: { topupId: t.id } })).toBe(2);
    });

    it('unggah ulang ditolak: maks. 3 penolakan, nominal transfer dipakai top up terbuka lain', async () => {
      const a = await customer();
      const b = await customer();
      const t = (await createTopup(a.token, 45_000).expect(201)).body as Topup;
      await http()
        .post(`/api/v1/admin/topups/${t.id}/reject`)
        .set('Authorization', admin)
        .send({ reason: 'Belum ada transfer masuk.' })
        .expect(200);

      // Top up lain (pengguna berbeda) kini memakai nominal transfer yang sama.
      const other = (await createTopup(b.token, 30_000).expect(201)).body as Topup;
      await prisma().topupRequest.update({
        where: { id: other.id },
        data: { amount: t.amount, uniqueCode: t.uniqueCode, totalAmount: t.totalAmount },
      });
      const clash = await submitProof(a.token, t.id);
      expect(clash.status).toBe(409);
      expect(clash.body).toMatchObject({
        code: 'TOPUP_INVALID_STATE',
        details: { reason: 'TOTAL_AMOUNT_IN_USE' },
      });
      await http()
        .post(`/api/v1/wallet/topups/${other.id}/cancel`)
        .set('Authorization', b.token)
        .expect(200);

      await prisma().topupRequest.update({ where: { id: t.id }, data: { rejectionCount: 3 } });
      const limit = await submitProof(a.token, t.id);
      expect(limit.status).toBe(409);
      expect(limit.body.details).toEqual({ reason: 'REUPLOAD_LIMIT' });
    });

    it('IDOR & role: top up orang lain 404; mitra tidak bisa top up; non-admin tidak bisa menyetujui', async () => {
      const a = await customer();
      const b = await customer();
      const t = (await createTopup(a.token, 20_000).expect(201)).body as Topup;
      await http().get(`/api/v1/wallet/topups/${t.id}`).set('Authorization', b.token).expect(404);
      await http()
        .post(`/api/v1/wallet/topups/${t.id}/cancel`)
        .set('Authorization', b.token)
        .expect(404);
      await createTopup(merchant.token, 20_000).expect(403);
      await http()
        .post(`/api/v1/admin/topups/${t.id}/approve`)
        .set('Authorization', a.token)
        .expect(403);
    });
  });

  describe('tarik saldo', () => {
    it('tanpa rekening → 400; saldo kurang → 409; min Rp50.000', async () => {
      const c = await customer();
      await fund(c.token, 60_000);
      const noBank = await withdraw(c.token, 50_000).expect(400);
      expect(noBank.body.details).toEqual([expect.objectContaining({ field: 'bankAccountId' })]);
      await addBank(c.token);
      await withdraw(c.token, 49_999).expect(400);
      const short = await withdraw(c.token, 70_000).expect(409);
      expect(short.body.code).toBe('INSUFFICIENT_BALANCE');
      expect(await prisma().withdrawal.count({ where: { userId: c.id } })).toBe(0);
    });

    it('ajukan → ditahan; admin transfer + no. referensi → selesai; riwayat Ditahan → Selesai', async () => {
      const c = await customer();
      const t = await fund(c.token, 100_000);
      await addBank(c.token, '9876543210');

      const w = await withdraw(c.token, 50_000).expect(201);
      expect(w.body).toMatchObject({
        code: expect.stringMatching(/^WD-\d{8}$/),
        amount: 50_000,
        fee: 0,
        receiveAmount: 50_000,
        accountNumberMasked: '••••3210',
        status: 'REQUESTED',
      });
      expect(JSON.stringify(w.body)).not.toContain('9876543210');
      expect(await wallet(c.token)).toMatchObject({
        available: t.totalAmount - 50_000,
        held: 50_000,
        openWithdrawals: [expect.objectContaining({ id: w.body.id })],
      });

      const held = await http()
        .get('/api/v1/wallet/history?status=HELD')
        .set('Authorization', c.token)
        .expect(200);
      expect(held.body.items).toEqual([
        expect.objectContaining({
          amount: -50_000,
          direction: 'OUT',
          status: 'HELD',
          statusLabel: 'Ditahan',
        }),
      ]);
      const incoming = await http()
        .get('/api/v1/wallet/history?direction=IN')
        .set('Authorization', c.token)
        .expect(200);
      expect(incoming.body.items).toEqual([
        expect.objectContaining({
          amount: t.totalAmount,
          status: 'SUCCESS',
          statusLabel: 'Berhasil',
        }),
      ]);

      const detail = await http()
        .get(`/api/v1/admin/withdrawals/${w.body.id}`)
        .set('Authorization', admin)
        .expect(200);
      expect(detail.body).toMatchObject({
        accountNumber: '9876543210',
        nameMatches: true,
        currentHeld: 50_000,
      });

      const proofId = await fakeUpload(ctx, () =>
        http()
          .post('/api/v1/uploads/signature')
          .set('Authorization', admin)
          .send({ purpose: 'TRANSFER_PROOF' }),
      );
      const done = await http()
        .post(`/api/v1/admin/withdrawals/${w.body.id}/complete`)
        .set('Authorization', admin)
        .send({ referenceNumber: 'BCA-REF-001', proofPublicId: proofId })
        .expect(200);
      expect(done.body).toMatchObject({ status: 'COMPLETED', referenceNumber: 'BCA-REF-001' });
      expect(done.body.proofUrl).toEqual(expect.any(String));
      expect(await wallet(c.token)).toMatchObject({
        available: t.totalAmount - 50_000,
        held: 0,
        openWithdrawals: [],
      });

      await http()
        .post(`/api/v1/admin/withdrawals/${w.body.id}/reject`)
        .set('Authorization', admin)
        .send({ reason: 'Terlambat ditolak' })
        .expect(409);

      const all = await http()
        .get('/api/v1/wallet/history?status=DONE&direction=OUT')
        .set('Authorization', c.token)
        .expect(200);
      expect(all.body.items).toEqual([
        expect.objectContaining({ status: 'COMPLETED', statusLabel: 'Selesai' }),
      ]);
      await ctx.mail.waitFor(c.email, 'wallet.withdrawal_completed');
    });

    it('admin tolak → saldo kembali ke tersedia (11j)', async () => {
      const c = await customer();
      const t = await fund(c.token, 80_000);
      await addBank(c.token);
      const w = await withdraw(c.token, 60_000).expect(201);
      await http()
        .post(`/api/v1/admin/withdrawals/${w.body.id}/reject`)
        .set('Authorization', admin)
        .send({ reason: 'Nama pemilik rekening tidak sesuai.' })
        .expect(200);
      expect(await wallet(c.token)).toMatchObject({ available: t.totalAmount, held: 0 });
      const mine = await http()
        .get(`/api/v1/wallet/withdrawals/${w.body.id}`)
        .set('Authorization', c.token)
        .expect(200);
      expect(mine.body).toMatchObject({
        status: 'REJECTED',
        rejectReason: 'Nama pemilik rekening tidak sesuai.',
      });
      const history = await http()
        .get('/api/v1/wallet/history')
        .set('Authorization', c.token)
        .expect(200);
      const statuses = (history.body.items as { status: string; amount: number }[]).map(
        (i) => `${i.status}:${i.amount}`,
      );
      expect(statuses).toEqual(['SUCCESS:60000', 'RETURNED:-60000', `SUCCESS:${t.totalAmount}`]);
      await ctx.mail.waitFor(c.email, 'wallet.withdrawal_rejected');
    });

    it('dua pengajuan bersamaan atas seluruh saldo → hanya satu yang lolos', async () => {
      const c = await customer();
      const t = await fund(c.token, 60_000);
      await addBank(c.token);
      const results = await Promise.all([
        withdraw(c.token, t.totalAmount),
        withdraw(c.token, t.totalAmount),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await wallet(c.token)).toMatchObject({ available: 0, held: t.totalAmount });
    });

    it('mitra bisa menarik saldo; penarikan orang lain 404', async () => {
      const c = await customer();
      const w = await http()
        .get('/api/v1/wallet/withdrawals')
        .set('Authorization', merchant.token)
        .expect(200);
      expect(w.body).toEqual([]);
      const fundee = await customer();
      await fund(fundee.token, 60_000);
      await addBank(fundee.token);
      const own = await withdraw(fundee.token, 50_000).expect(201);
      await http()
        .get(`/api/v1/wallet/withdrawals/${own.body.id}`)
        .set('Authorization', c.token)
        .expect(404);
      await http()
        .get(`/api/v1/admin/withdrawals/${own.body.id}`)
        .set('Authorization', fundee.token)
        .expect(403);
    });

    it('hapus akun ditolak selama saldo > 0', async () => {
      const c = await customer();
      await fund(c.token, 20_000);
      const r = await http().delete('/api/v1/me').set('Authorization', c.token).expect(409);
      expect(r.body.code).toBe('ACCOUNT_DELETE_BLOCKED');
      expect(r.body.details.reasons[0]).toContain('Saldo masih');
    });
  });

  describe('ledger & rekonsiliasi (A08)', () => {
    it('selisih = Rp0 dan tidak ada jurnal tak seimbang', async () => {
      const r = await http()
        .get('/api/v1/admin/ledger/reconciliation')
        .set('Authorization', admin)
        .expect(200);
      expect(r.body).toMatchObject({ difference: 0, unbalancedEntries: 0, balanced: true });
      expect(r.body.adminBank).toBe(r.body.userBalances.total + r.body.commission + r.body.escrow);
      await http()
        .get('/api/v1/admin/ledger/reconciliation')
        .set('Authorization', merchant.token)
        .expect(403);
    });

    it('daftar jurnal per tab + cari kode + ekspor CSV', async () => {
      const c = await customer();
      const t = await fund(c.token, 40_000);
      const list = await http()
        .get(`/api/v1/admin/ledger/entries?group=TOPUP&q=${t.code}`)
        .set('Authorization', admin)
        .expect(200);
      expect(list.body.items).toEqual([
        expect.objectContaining({
          type: 'TOPUP_APPROVED',
          referenceCode: t.code,
          amount: t.totalAmount,
          lines: expect.arrayContaining([
            expect.objectContaining({ accountType: 'ADMIN_BANK', debit: t.totalAmount }),
            expect.objectContaining({ accountType: 'USER_AVAILABLE', credit: t.totalAmount }),
          ]),
        }),
      ]);
      expect(list.body.counts).toMatchObject({ TOPUP: 1, WITHDRAWAL: 0, ORDER: 0 });

      const csv = await http()
        .get(`/api/v1/admin/ledger/entries.csv?q=${t.code}`)
        .set('Authorization', admin)
        .expect(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      expect(csv.headers['content-disposition']).toMatch(/attachment; filename="jurnal-/);
      const rows = csv.text
        .replace(/^\uFEFF/, '')
        .trim()
        .split('\r\n');
      expect(rows[0]).toBe('waktu_wib,jenis,kode_referensi,keterangan,akun,debit,kredit,entry_id');
      expect(rows).toHaveLength(3);

      await http()
        .get('/api/v1/admin/ledger/entries?from=2026-13-01')
        .set('Authorization', admin)
        .expect(400);
    });

    it('DB menolak perubahan saldo di luar ledger, jurnal tak seimbang, dan edit jurnal', async () => {
      const c = await customer();
      await fund(c.token, 20_000);
      const db = prisma();
      const acc = await db.ledgerAccount.findFirstOrThrow({
        where: { userId: c.id, type: 'USER_AVAILABLE' },
      });

      await expect(
        db.ledgerAccount.update({
          where: { id: acc.id },
          data: { balance: { increment: 1_000_000 } },
        }),
      ).rejects.toThrow();
      await expect(
        db.journalEntry.create({
          data: {
            type: 'ADJUSTMENT',
            idempotencyKey: `test:unbalanced:${randomUUID()}`,
            description: 'tidak seimbang',
            lines: {
              create: [
                { accountId: acc.id, debit: 0, credit: 5_000 },
                { accountId: 'cledgeradminbank000000001', debit: 4_000, credit: 0 },
              ],
            },
          },
        }),
      ).rejects.toThrow();
      const line = await db.journalLine.findFirstOrThrow({ where: { accountId: acc.id } });
      await expect(
        db.journalLine.update({ where: { id: line.id }, data: { credit: 999_999 } }),
      ).rejects.toThrow();
      await expect(db.journalLine.delete({ where: { id: line.id } })).rejects.toThrow();

      const after = await db.ledgerAccount.findUniqueOrThrow({ where: { id: acc.id } });
      expect(after.balance).toBe(acc.balance);
    });
  });
});
