import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { OrdersService } from '@/modules/orders/orders.service';
import { registerAndVerify, TEST_PASSWORD } from '../utils/auth-helpers';
import { createTestApp } from '../utils/create-test-app';
import {
  type Ctx,
  type RegisteredPartner,
  SETUP_TIMEOUT_MS,
  activeCourier,
  activeMerchant,
  createAdmin,
  offsetKm,
  randomBase,
} from '../utils/partner-helpers';
import { balances, fundCustomer } from '../utils/wallet-helpers';

interface SettingItem {
  key: string;
  value: Record<string, unknown>;
  updatedBy: { id: string; name: string } | null;
}

describe('Admin, template & pengaturan (e2e)', () => {
  let ctx: Ctx;
  let admin: string;
  let adminId: string;
  let merchant: RegisteredPartner;
  let courier: RegisteredPartner;
  let shopId: string;
  let menuItemId: string;
  let loc: { lat: number; lng: number };
  const http = () => request(ctx.app.getHttpServer());
  const prisma = () => ctx.app.get(PrismaService);

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await createAdmin(ctx);
    adminId = (await http().get('/api/v1/me').set('Authorization', admin).expect(200)).body.id;
    loc = randomBase();
    merchant = await activeMerchant(ctx, admin, { name: 'Warung Admin Uji', location: loc });
    courier = await activeCourier(ctx, admin);
    shopId = (await http().get('/api/v1/merchant/shop').set('Authorization', merchant.token)).body
      .id;
    const cat = await http()
      .post('/api/v1/merchant/menu-categories')
      .set('Authorization', merchant.token)
      .send({ name: 'Menu' });
    menuItemId = (
      await http()
        .post('/api/v1/merchant/menu-items')
        .set('Authorization', merchant.token)
        .send({ categoryId: cat.body.id, name: 'Nasi goreng', price: 20_000 })
        .expect(201)
    ).body.id;
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    await ctx?.app.close();
  });

  const getSetting = async (key: string) =>
    (
      (await http().get('/api/v1/admin/settings').set('Authorization', admin).expect(200)).body
        .items as SettingItem[]
    ).find((i) => i.key === key)!;
  const putSetting = (key: string, value: unknown) =>
    http().put(`/api/v1/admin/settings/${key}`).set('Authorization', admin).send({ value });

  async function customerWithAddress() {
    const { email, login } = await registerAndVerify(http, ctx.mail, 'adminuji');
    const token = `Bearer ${login.body.accessToken as string}`;
    const addr = await http()
      .post('/api/v1/me/addresses')
      .set('Authorization', token)
      .send({
        label: 'Rumah',
        address: 'Jl. Melati No. 12',
        receiverName: 'Sinta',
        receiverPhone: '081234567890',
        location: offsetKm(loc, 1),
      })
      .expect(201);
    return { email, token, id: login.body.user.id as string, addressId: addr.body.id as string };
  }

  async function checkout(c: { token: string; addressId: string }) {
    const body = { shopId, addressId: c.addressId, items: [{ menuItemId, qty: 1 }], promoId: null };
    const q = await http()
      .post('/api/v1/pricing/quote')
      .set('Authorization', c.token)
      .send(body)
      .expect(200);
    return {
      quote: q.body as { total: number; delivery: { withinRange: boolean; maxDistanceKm: number } },
      res: await http()
        .post('/api/v1/orders')
        .set('Authorization', c.token)
        .set('Idempotency-Key', randomUUID())
        .send({ ...body, expectedTotal: q.body.total }),
    };
  }

  describe('pengaturan (A09)', () => {
    it('semua kelompok tampil; validasi; perubahan berlaku untuk pesanan baru & tercatat di audit', async () => {
      const all = await http()
        .get('/api/v1/admin/settings')
        .set('Authorization', admin)
        .expect(200);
      expect((all.body.items as SettingItem[]).map((i) => i.key).sort()).toEqual([
        'finance.adminBank',
        'finance.fees',
        'finance.limits',
        'operations.timeouts',
        'pricing.food',
        'pricing.parcel',
      ]);
      await http().get('/api/v1/admin/settings').set('Authorization', merchant.token).expect(403);
      await putSetting('tidak.ada', {}).expect(404);
      const bad = await putSetting('finance.fees', {
        merchantCommissionPct: 80,
        courierCutPct: 10,
      }).expect(400);
      expect(bad.body.details).toEqual([
        expect.objectContaining({ field: 'value.merchantCommissionPct' }),
      ]);
      const limitsBad = await putSetting('finance.limits', {
        ...(await getSetting('finance.limits')).value,
        topupMin: 3_000_000,
      }).expect(400);
      expect(JSON.stringify(limitsBad.body.details)).toContain('topupMin');

      const fees = await putSetting('finance.fees', {
        merchantCommissionPct: 12,
        courierCutPct: 10,
      }).expect(200);
      expect(fees.body).toMatchObject({
        value: { merchantCommissionPct: 12 },
        updatedBy: { id: adminId },
      });
      const timeouts = await getSetting('operations.timeouts');
      await putSetting('operations.timeouts', {
        ...timeouts.value,
        merchantResponseMinutes: 3,
      }).expect(200);
      try {
        const c = await customerWithAddress();
        await fundCustomer(ctx, admin, c.token, 100_000);
        const { res } = await checkout(c);
        expect(res.status).toBe(201);
        const order = await prisma().order.findUniqueOrThrow({ where: { id: res.body.id } });
        expect(order.commissionPct).toBe(12);
        const deadlineMin = (order.merchantDeadline.getTime() - order.createdAt.getTime()) / 60_000;
        expect(deadlineMin).toBeCloseTo(3, 1);

        // Jarak maksimal ongkir makanan
        const food = await getSetting('pricing.food');
        await putSetting('pricing.food', { ...food.value, maxDistanceKm: 1 }).expect(200);
        try {
          const far = await checkout(c);
          expect(far.quote.delivery).toMatchObject({ withinRange: false, maxDistanceKm: 1 });
          expect(far.res.status).toBe(409);
          expect(far.res.body.code).toBe('DELIVERY_TOO_FAR');
        } finally {
          await putSetting('pricing.food', food.value).expect(200);
        }
      } finally {
        await putSetting('finance.fees', { merchantCommissionPct: 10, courierCutPct: 10 }).expect(
          200,
        );
        await putSetting('operations.timeouts', timeouts.value).expect(200);
      }

      const logs = await http()
        .get('/api/v1/admin/audit-logs?entityType=setting&entityId=finance.fees')
        .set('Authorization', admin)
        .expect(200);
      expect(logs.body.items[0]).toMatchObject({
        action: 'settings.update',
        actorId: adminId,
        after: { merchantCommissionPct: 10 },
        before: { merchantCommissionPct: 12 },
      });
    });
  });

  describe('pengguna (A07)', () => {
    it('penyesuaian saldo (ledger + audit), min. tarik per peran, tangguhkan & aktifkan', async () => {
      // Kurir: tambah saldo Rp30.000 (lawan: komisi platform), lalu tarik Rp20.000 (min. kurir)
      const adjust = () =>
        http()
          .post(`/api/v1/admin/users/${courier.userId}/balance-adjustments`)
          .set('Authorization', admin)
          .set('Idempotency-Key', randomUUID());
      await adjust().send({ direction: 'CREDIT', amount: 30_000, reason: 'ok' }).expect(400); // alasan terlalu pendek
      const before = await balances(ctx, courier.token);
      const r = await adjust()
        .send({ direction: 'CREDIT', amount: 30_000, reason: 'Kompensasi kendala aplikasi' })
        .expect(201);
      expect(r.body.balance.available).toBe(before.available + 30_000);
      const tooMuch = await adjust()
        .send({
          direction: 'DEBIT',
          amount: before.available + 30_001,
          reason: 'Koreksi kelebihan',
        })
        .expect(409);
      expect(tooMuch.body.code).toBe('INSUFFICIENT_BALANCE');

      await http()
        .post('/api/v1/me/bank-accounts')
        .set('Authorization', courier.token)
        .send({ bank: 'BCA', accountNumber: '1122334455' });
      await http()
        .post('/api/v1/wallet/withdrawals')
        .set('Authorization', courier.token)
        .set('Idempotency-Key', randomUUID())
        .send({ amount: 20_000 })
        .expect(201);

      const entry = await prisma().journalEntry.findFirstOrThrow({
        where: { type: 'ADJUSTMENT', referenceId: courier.userId },
        include: { lines: { include: { account: true } } },
        orderBy: { createdAt: 'desc' },
      });
      expect(entry.lines.map((l) => [l.account.type, l.debit, l.credit]).sort()).toEqual(
        [
          ['COMMISSION', 30_000, 0],
          ['USER_AVAILABLE', 0, 30_000],
        ].sort(),
      );
      const audit = await prisma().auditLog.findFirst({
        where: { entityId: courier.userId, action: 'user.balance_adjust' },
      });
      expect(audit?.after).toMatchObject({ amount: 30_000, counterAccount: 'COMMISSION' });

      // Daftar & detail
      const list = await http()
        .get(`/api/v1/admin/users?role=COURIER&q=${encodeURIComponent('Andi')}`)
        .set('Authorization', admin)
        .expect(200);
      expect((list.body.items as { id: string }[]).map((u) => u.id)).toContain(courier.userId);
      const detail = await http()
        .get(`/api/v1/admin/users/${courier.userId}`)
        .set('Authorization', admin)
        .expect(200);
      expect(detail.body).toMatchObject({
        role: 'COURIER',
        vehicle: { plate: expect.any(String) },
        lastActiveAt: expect.any(String),
      });

      // Tangguhkan pelanggan: token langsung tidak berlaku, login ditolak
      const c = await customerWithAddress();
      await http()
        .post(`/api/v1/admin/users/${c.id}/suspend`)
        .set('Authorization', admin)
        .send({ reason: 'x' })
        .expect(400);
      const s = await http()
        .post(`/api/v1/admin/users/${c.id}/suspend`)
        .set('Authorization', admin)
        .send({ reason: 'Laporan penipuan berulang' })
        .expect(200);
      expect(s.body.status).toBe('SUSPENDED');
      await http().get('/api/v1/me').set('Authorization', c.token).expect(401);
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ email: c.email, password: TEST_PASSWORD, role: 'CUSTOMER' })
        .expect(403);
      expect(login.body.code).toBe('ACCOUNT_SUSPENDED');
      await http()
        .post(`/api/v1/admin/users/${c.id}/activate`)
        .set('Authorization', admin)
        .send({})
        .expect(200);
      await http()
        .post('/api/v1/auth/login')
        .send({ email: c.email, password: TEST_PASSWORD, role: 'CUSTOMER' })
        .expect(200);
      await http()
        .post(`/api/v1/admin/users/${adminId}/suspend`)
        .set('Authorization', admin)
        .send({ reason: 'Diri sendiri' })
        .expect(409);
      expect(
        await prisma().auditLog.count({
          where: { entityId: c.id, action: { in: ['user.suspend', 'user.activate'] } },
        }),
      ).toBe(2);
    });
  });

  describe('pesanan & ringkasan (A01, A06)', () => {
    it('daftar & detail pesanan dengan aliran dana; ringkasan KPI & antrean; pencarian', async () => {
      const c = await customerWithAddress();
      await fundCustomer(ctx, admin, c.token, 100_000);
      const { res } = await checkout(c);
      const id = res.body.id as string;
      const m = (a: string, body: object = {}) =>
        http()
          .post(`/api/v1/merchant/orders/${id}/${a}`)
          .set('Authorization', merchant.token)
          .send(body);
      await m('accept', { prepMinutes: 10 }).expect(200);
      await m('start-cooking').expect(200);
      await m('ready').expect(200);
      await ctx.app.get(OrdersService).assignCourier(id, courier.userId);
      await m('hand-over').expect(200);
      await http()
        .post(`/api/v1/courier/orders/${id}/deliver`)
        .set('Authorization', courier.token)
        .expect(200);

      const list = await http()
        .get(`/api/v1/admin/orders?q=${res.body.code}`)
        .set('Authorization', admin)
        .expect(200);
      expect(list.body.items).toEqual([
        expect.objectContaining({
          type: 'FOOD',
          id,
          code: res.body.code,
          partner: 'Warung Admin Uji',
          status: 'DELIVERED',
        }),
      ]);
      const done = await http()
        .get('/api/v1/admin/orders?type=FOOD&status=DONE&limit=100')
        .set('Authorization', admin)
        .expect(200);
      expect((done.body.items as { id: string }[]).map((x) => x.id)).toContain(id);

      const detail = await http()
        .get(`/api/v1/admin/orders/food/${id}`)
        .set('Authorization', admin)
        .expect(200);
      expect(detail.body.funds).toMatchObject({
        status: 'SETTLED',
        merchantShare: 18_000,
        commissionPct: 10,
      });
      expect((detail.body.ledger as { type: string }[]).map((e) => e.type)).toEqual([
        'ORDER_HOLD',
        'ORDER_SETTLED',
      ]);

      const search = await http()
        .get(`/api/v1/admin/search?q=${res.body.code}`)
        .set('Authorization', admin)
        .expect(200);
      expect(search.body.orders).toEqual([expect.objectContaining({ id })]);

      const dash = await http()
        .get('/api/v1/admin/dashboard')
        .set('Authorization', admin)
        .expect(200);
      expect(dash.body.kpi.transactionValue.today).toBeGreaterThanOrEqual(res.body.payment.total);
      expect(dash.body.kpi.orders.food).toBeGreaterThanOrEqual(1);
      expect(dash.body.kpi.commission.today).toBeGreaterThan(0);
      expect(dash.body.chart7d).toHaveLength(7);
      expect(dash.body.queue).toMatchObject({
        verifications: { count: expect.any(Number) },
        topups: { count: expect.any(Number) },
        withdrawals: { count: expect.any(Number) },
        tickets: { count: expect.any(Number), highPriority: expect.any(Number) },
      });
      expect(dash.body.recentActivity.length).toBeGreaterThan(0);
    });
  });

  describe('template (A10)', () => {
    it('draf disanitasi, variabel divalidasi, pratinjau, email uji, terbitkan & kembalikan versi', async () => {
      const list = await http()
        .get('/api/v1/admin/templates')
        .set('Authorization', admin)
        .expect(200);
      expect(list.body.counts.EMAIL).toBeGreaterThanOrEqual(12);
      expect(list.body.counts.PAGE).toBeGreaterThanOrEqual(3);
      const otp = (list.body.items as { id: string; key: string; status: string }[]).find(
        (t) => t.key === 'auth.verify_email',
      )!;
      expect(otp.status).toBe('ACTIVE');
      const before = await http()
        .get(`/api/v1/admin/templates/${otp.id}`)
        .set('Authorization', admin)
        .expect(200);
      const original = before.body.active as { version: number; subject: string; html: string };

      const unknownVar = await http()
        .put(`/api/v1/admin/templates/${otp.id}/draft`)
        .set('Authorization', admin)
        .send({ subject: 'Kode {{kode_otp}}', html: original.html });
      expect(unknownVar.status).toBe(400);

      const marker = 'Kode rahasia Antarin versi baru';
      const draft = await http()
        .put(`/api/v1/admin/templates/${otp.id}/draft`)
        .set('Authorization', admin)
        .send({
          subject: 'Verifikasi Antarin: {{code}}',
          html:
            original.html.replace('Verifikasi email kamu', marker) +
            '<script>alert(1)</script><img src="x" onerror="alert(2)">',
        })
        .expect(200);
      expect(draft.body.draft.html).toContain(marker);
      expect(draft.body.draft.html).not.toMatch(/<script|onerror/);
      expect(draft.body.versions[0]).toMatchObject({ status: 'DRAFT' });

      const preview = await http()
        .post(`/api/v1/admin/templates/${otp.id}/preview`)
        .set('Authorization', admin)
        .send({})
        .expect(200);
      expect(preview.body.subject).toBe('Verifikasi Antarin: 482193');
      expect(preview.body.html).toContain('Sinta Rahma');

      const adminEmail = (await prisma().user.findUniqueOrThrow({ where: { id: adminId } })).email;
      const sent = await http()
        .post(`/api/v1/admin/templates/${otp.id}/test-email`)
        .set('Authorization', admin)
        .send({})
        .expect(202);
      expect(sent.body.sentTo).toBe(adminEmail);
      const testMail = await ctx.mail.waitFor(adminEmail, 'auth.verify_email');
      expect(testMail.subject).toBe('[UJI] Verifikasi Antarin: 482193');
      expect(testMail.html).toContain(marker);

      // Sebelum terbit: email asli masih versi lama
      const c1 = await registerAndVerify(http, ctx.mail, 'tplold');
      expect((await ctx.mail.waitFor(c1.email, 'auth.verify_email')).html).not.toContain(marker);

      const pub = await http()
        .post(`/api/v1/admin/templates/${otp.id}/publish`)
        .set('Authorization', admin)
        .send({})
        .expect(200);
      expect(pub.body.activeVersion).toBe(original.version + 1);
      const c2 = await registerAndVerify(http, ctx.mail, 'tplnew');
      const newMail = await ctx.mail.waitFor(c2.email, 'auth.verify_email');
      expect(newMail.html).toContain(marker);
      expect(newMail.subject).toMatch(/^Verifikasi Antarin: \d{6}$/);

      // Versi lama tetap bisa dilihat & diterbitkan ulang (rollback)
      const old = await http()
        .get(`/api/v1/admin/templates/${otp.id}/versions/${original.version}`)
        .set('Authorization', admin)
        .expect(200);
      expect(old.body.html).toBe(original.html);
      const rollback = await http()
        .post(`/api/v1/admin/templates/${otp.id}/publish`)
        .set('Authorization', admin)
        .send({ version: original.version })
        .expect(200);
      expect(rollback.body.activeVersion).toBe(original.version);
      expect(
        (rollback.body.versions as { version: number; status: string }[]).find(
          (v) => v.version === original.version + 1,
        )?.status,
      ).toBe('ARCHIVED');
      await http()
        .post(`/api/v1/admin/templates/${otp.id}/publish`)
        .set('Authorization', admin)
        .send({})
        .expect(409);
      expect(
        await prisma().auditLog.count({ where: { entityId: otp.id, action: 'template.publish' } }),
      ).toBeGreaterThanOrEqual(2);
    });

    it('halaman legal publik & halaman baru (draf → terbit)', async () => {
      const terms = await http().get('/api/v1/pages/terms').expect(200);
      expect(terms.body).toMatchObject({ key: 'terms', title: 'Syarat & ketentuan' });
      const key = `kebijakan-${randomUUID().slice(0, 8)}`;
      const created = await http()
        .post('/api/v1/admin/templates')
        .set('Authorization', admin)
        .send({ key, title: 'Kebijakan refund', html: '<h1>Refund</h1><p onclick="x()">Isi</p>' })
        .expect(201);
      expect(created.body).toMatchObject({ kind: 'PAGE', status: 'DRAFT' });
      await http().get(`/api/v1/pages/${key}`).expect(404);
      await http()
        .post('/api/v1/admin/templates')
        .set('Authorization', admin)
        .send({ key, title: 'Dobel', html: '<p>x</p>' })
        .expect(400);
      await http()
        .post(`/api/v1/admin/templates/${created.body.id}/publish`)
        .set('Authorization', admin)
        .send({})
        .expect(200);
      const page = await http().get(`/api/v1/pages/${key}`).expect(200);
      expect(page.body.html).toBe('<h1>Refund</h1><p>Isi</p>');
      await http().get('/api/v1/admin/templates').set('Authorization', merchant.token).expect(403);
    });
  });
});
