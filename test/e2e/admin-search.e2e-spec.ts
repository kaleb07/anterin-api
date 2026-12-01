import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { toWibDate } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { registerAndVerify } from '../utils/auth-helpers';
import { createTestApp } from '../utils/create-test-app';
import {
  type Ctx,
  SETUP_TIMEOUT_MS,
  createAdmin,
  fakeUpload,
  registerMerchant,
} from '../utils/partner-helpers';

/** Token huruf acak (nama/warung hanya boleh huruf & spasi) agar pencarian tidak bentrok antar-run. */
function word(len = 8): string {
  const abc = 'abcdefghijklmnopqrstuvwxyz';
  return Array.from({ length: len }, () => abc[Math.floor(Math.random() * abc.length)]).join('');
}

const DAY_MS = 86_400_000;

/**
 * Pencarian & filter antrean admin (Fase 12): verifikasi mitra (A02), top up (A03), dan
 * penarikan (A04) — `q`, rentang tanggal WIB, peran, dan tanda lewat batas.
 */
describe('Admin: pencarian antrean verifikasi, top up, penarikan (e2e)', () => {
  let ctx: Ctx;
  let admin: string;
  const http = () => request(ctx.app.getHttpServer());
  const prisma = () => ctx.app.get(PrismaService);
  const today = () => toWibDate(new Date());
  const tomorrow = () => toWibDate(new Date(Date.now() + DAY_MS));
  const yesterday = () => toWibDate(new Date(Date.now() - DAY_MS));

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await createAdmin(ctx);
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    await ctx?.app.close();
  });

  async function customer(name: string) {
    const { email, login } = await registerAndVerify(http, ctx.mail, 'cariadmin');
    const id = login.body.user.id as string;
    await prisma().user.update({ where: { id }, data: { name } });
    return { email, id, token: `Bearer ${login.body.accessToken as string}` };
  }

  const ids = async (path: string) =>
    (
      (await http().get(path).set('Authorization', admin).expect(200)).body.items as {
        id: string;
      }[]
    ).map((x) => x.id);

  it('verifikasi mitra: q = nama warung, nama/email/telepon pemilik (telepon lokal → +62)', async () => {
    const shop = `Warung ${word()}`;
    const m = await registerMerchant(ctx, { name: shop });
    const owner = await prisma().user.findUniqueOrThrow({ where: { id: m.userId } });
    const list = (q: string) =>
      ids(`/api/v1/admin/partner-applications?limit=100&q=${encodeURIComponent(q)}`);

    expect(await list(shop.toUpperCase())).toContain(m.applicationId);
    expect(await list(m.email)).toContain(m.applicationId);
    expect(owner.phone).toMatch(/^\+62/);
    expect(await list(owner.phone!)).toContain(m.applicationId);
    expect(await list(`0${owner.phone!.slice(3)}`)).toContain(m.applicationId);
    expect(await list(word(12))).not.toContain(m.applicationId);
    // Tetap menghormati filter status/tipe
    expect(
      await ids(`/api/v1/admin/partner-applications?q=${encodeURIComponent(shop)}&type=COURIER`),
    ).not.toContain(m.applicationId);
    await http()
      .get(`/api/v1/admin/partner-applications?q=${'x'.repeat(101)}`)
      .set('Authorization', admin)
      .expect(400);
  });

  it('top up: q = kode / nama / email / nominal persis; rentang tanggal WIB', async () => {
    const name = `Pengguna ${word()}`;
    const c = await customer(name);
    const t = await http()
      .post('/api/v1/wallet/topups')
      .set('Authorization', c.token)
      .set('Idempotency-Key', randomUUID())
      .send({ amount: 100_000 })
      .expect(201);
    const publicId = await fakeUpload(ctx, () =>
      http()
        .post('/api/v1/uploads/signature')
        .set('Authorization', c.token)
        .send({ purpose: 'TOPUP_PROOF' }),
    );
    await http()
      .post(`/api/v1/wallet/topups/${t.body.id as string}/proof`)
      .set('Authorization', c.token)
      .send({ publicId, senderName: name, senderBank: 'BCA' })
      .expect(200);
    const id = t.body.id as string;
    const total = t.body.totalAmount as number;
    const list = (query: string) => ids(`/api/v1/admin/topups?limit=100&${query}`);
    const q = (v: string) => `q=${encodeURIComponent(v)}`;

    expect(await list(q(t.body.code as string))).toContain(id);
    expect(await list(q(name.split(' ')[1].toUpperCase()))).toContain(id);
    expect(await list(q(c.email))).toContain(id);
    expect(await list(q(String(total)))).toContain(id);
    expect(await list(q(`Rp ${total.toLocaleString('id-ID')}`))).toContain(id);
    expect(await list(`${q(String(total))}&status=APPROVED`)).not.toContain(id);
    expect(await list(q(word(12)))).not.toContain(id);

    expect(await list(`${q(c.email)}&from=${today()}&to=${today()}`)).toContain(id);
    expect(await list(`${q(c.email)}&from=${tomorrow()}`)).not.toContain(id);
    expect(await list(`${q(c.email)}&to=${yesterday()}`)).not.toContain(id);
    for (const bad of ['from=2026-1-1', 'to=kemarin', `q=${'x'.repeat(101)}`]) {
      await http().get(`/api/v1/admin/topups?${bad}`).set('Authorization', admin).expect(400);
    }
  });

  it('penarikan: q = kode / nama / pemilik rekening; peran; tanggal; overdue', async () => {
    const name = `Pengguna ${word()}`;
    const c = await customer(name);
    // Saldo lewat jurnal sungguhan: top up disetujui admin.
    const t = await http()
      .post('/api/v1/wallet/topups')
      .set('Authorization', c.token)
      .set('Idempotency-Key', randomUUID())
      .send({ amount: 100_000 })
      .expect(201);
    const publicId = await fakeUpload(ctx, () =>
      http()
        .post('/api/v1/uploads/signature')
        .set('Authorization', c.token)
        .send({ purpose: 'TOPUP_PROOF' }),
    );
    await http()
      .post(`/api/v1/wallet/topups/${t.body.id as string}/proof`)
      .set('Authorization', c.token)
      .send({ publicId, senderName: name, senderBank: 'BCA' })
      .expect(200);
    await http()
      .post(`/api/v1/admin/topups/${t.body.id as string}/approve`)
      .set('Authorization', admin)
      .expect(200);
    await http()
      .post('/api/v1/me/bank-accounts')
      .set('Authorization', c.token)
      .send({ bank: 'BCA', accountNumber: '1234567890' })
      .expect(201);
    const w = await http()
      .post('/api/v1/wallet/withdrawals')
      .set('Authorization', c.token)
      .set('Idempotency-Key', randomUUID())
      .send({ amount: 50_000 })
      .expect(201);
    const id = w.body.id as string;
    const holder = `Rekening ${word()}`;
    await prisma().withdrawal.update({ where: { id }, data: { holderName: holder } });

    const list = (query: string) => ids(`/api/v1/admin/withdrawals?limit=100&${query}`);
    const q = (v: string) => `q=${encodeURIComponent(v)}`;
    expect(await list(q(w.body.code as string))).toContain(id);
    expect(await list(q(name.split(' ')[1]))).toContain(id);
    expect(await list(q(holder.toLowerCase()))).toContain(id);
    expect(await list(`${q(w.body.code as string)}&role=CUSTOMER`)).toContain(id);
    expect(await list(`${q(w.body.code as string)}&role=MERCHANT`)).not.toContain(id);
    expect(await list(`${q(w.body.code as string)}&from=${today()}&to=${today()}`)).toContain(id);
    expect(await list(`${q(w.body.code as string)}&from=${tomorrow()}`)).not.toContain(id);

    const item = async () =>
      (
        (
          await http()
            .get(`/api/v1/admin/withdrawals?limit=100&${q(w.body.code as string)}`)
            .set('Authorization', admin)
            .expect(200)
        ).body.items as { id: string; overdue: boolean }[]
      ).find((x) => x.id === id);
    expect(await item()).toMatchObject({ overdue: false });
    await prisma().withdrawal.update({
      where: { id },
      data: { dueAt: new Date(Date.now() - 60_000) },
    });
    expect(await item()).toMatchObject({ overdue: true });
    const detail = await http()
      .get(`/api/v1/admin/withdrawals/${id}`)
      .set('Authorization', admin)
      .expect(200);
    expect(detail.body.overdue).toBe(true);

    for (const bad of ['role=ADMIN', 'from=01-12-2026', `q=${'x'.repeat(101)}`]) {
      await http().get(`/api/v1/admin/withdrawals?${bad}`).set('Authorization', admin).expect(400);
    }
    await http().get('/api/v1/admin/withdrawals').set('Authorization', c.token).expect(403);
  });
});
