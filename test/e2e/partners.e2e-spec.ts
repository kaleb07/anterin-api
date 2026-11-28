import request from 'supertest';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { TEST_PASSWORD, registerAndVerify, uniqueEmail } from '../utils/auth-helpers';
import { createTestApp } from '../utils/create-test-app';
import {
  ALL_DAY,
  type Ctx,
  approve,
  createAdmin,
  fakeUpload,
  randomBase,
  registerMerchant,
  SETUP_TIMEOUT_MS,
} from '../utils/partner-helpers';

describe('Mitra: pendaftaran & verifikasi admin (e2e)', () => {
  let ctx: Ctx;
  let admin: string;
  const http = () => request(ctx.app.getHttpServer());

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await createAdmin(ctx);
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    await ctx?.app.close();
  });

  it('merchant: draft → kirim (OTP) → ditinjau → minta perbaikan → unggah ulang → disetujui', async () => {
    const email = uniqueEmail('merchantflow');
    const start = await http()
      .post('/api/v1/partners/registrations')
      .send({
        type: 'MERCHANT',
        name: 'Joko Santoso',
        email,
        phone: '081311112222',
        password: TEST_PASSWORD,
        acceptTerms: true,
      })
      .expect(201);
    const reg = { 'X-Registration-Token': start.body.registrationToken as string };

    // Belum lengkap → submit ditolak dengan daftar yang kurang
    const incomplete = await http()
      .post('/api/v1/partners/registrations/current/submit')
      .set(reg)
      .expect(400);
    expect(incomplete.body.code).toBe('APPLICATION_INCOMPLETE');
    expect(incomplete.body.details.missing).toEqual(
      expect.arrayContaining(['SHOP_DATA', 'KTP', 'SHOP_PHOTO', 'BANK_ACCOUNT']),
    );

    // Langkah 2–4
    await http()
      .put('/api/v1/partners/registrations/current/shop')
      .set(reg)
      .send({
        name: 'Bakso Mas Joko',
        categorySlugs: ['mie-bakso'],
        address: 'Jl. Sukajadi No. 88',
        location: randomBase(),
        hours: ALL_DAY,
      })
      .expect(200);
    const docs: Record<string, string> = {};
    for (const kind of ['KTP', 'SHOP_PHOTO', 'NIB']) {
      docs[kind] = await fakeUpload(ctx, () =>
        http().post('/api/v1/partners/registrations/current/uploads/signature').set(reg),
      );
      await http()
        .put(`/api/v1/partners/registrations/current/documents/${kind}`)
        .set(reg)
        .send({ publicId: docs[kind] })
        .expect(200);
    }
    const bank = await http()
      .put('/api/v1/partners/registrations/current/bank-account')
      .set(reg)
      .send({ bank: 'BCA', accountNumber: '8830011102' })
      .expect(200);
    expect(bank.body.bankAccount).toMatchObject({
      accountNumberMasked: '••••1102',
      holderName: 'Joko Santoso',
    });
    expect(bank.body.missing).toEqual([]);

    // Kirim → OTP; token pendaftaran hangus
    const sent = await http()
      .post('/api/v1/partners/registrations/current/submit')
      .set(reg)
      .expect(202);
    expect(sent.body.resendAfterSec).toBe(45);
    await http().get('/api/v1/partners/registrations/current').set(reg).expect(401);

    const code = await ctx.mail.otpFor(email, 'auth.verify_email');
    const verified = await http().post('/api/v1/auth/otp/verify').send({ email, code }).expect(200);
    expect(verified.body.user.role).toBe('MERCHANT');
    const token = `Bearer ${verified.body.accessToken as string}`;

    // M14: ditinjau, linimasa terisi, dokumen bisa dilihat pemilik via URL privat
    const status = await http()
      .get('/api/v1/partners/me/application')
      .set('Authorization', token)
      .expect(200);
    expect(status.body).toMatchObject({ status: 'REVIEW', type: 'MERCHANT' });
    expect(status.body.submittedAt).toBeTruthy();
    expect(status.body.emailVerifiedAt).toBeTruthy();
    const ktp = (
      status.body.items as { kind: string; documentUrl: string; editable: boolean }[]
    ).find((i) => i.kind === 'KTP')!;
    expect(ktp.documentUrl).toContain('/image/download?');
    expect(ktp.documentUrl).toContain('type=authenticated');
    expect(ktp.editable).toBe(false);
    // Saat ditinjau data terkunci
    await http()
      .put('/api/v1/partners/me/application/bank-account')
      .set('Authorization', token)
      .send({ bank: 'BRI', accountNumber: '1234567890' })
      .expect(409);

    // A02: antrean & detail
    const list = await http()
      .get('/api/v1/admin/partner-applications?type=MERCHANT')
      .set('Authorization', admin)
      .expect(200);
    const row = (list.body.items as { id: string; displayName: string }[]).find(
      (i) => i.id === start.body.applicationId,
    );
    expect(row).toMatchObject({ displayName: 'Bakso Mas Joko', reviewProgress: '0/6' });

    // Minta perbaikan tanpa alasan → ditolak
    const noReason = await http()
      .post(`/api/v1/admin/partner-applications/${start.body.applicationId}/review`)
      .set('Authorization', admin)
      .send({ decisions: [{ kind: 'SHOP_PHOTO', status: 'NEEDS_FIX' }], action: 'REQUEST_FIX' })
      .expect(409);
    expect(noReason.body.code).toBe('REVIEW_INVALID');
    // Setujui padahal ada yang tidak sesuai → ditolak
    await http()
      .post(`/api/v1/admin/partner-applications/${start.body.applicationId}/review`)
      .set('Authorization', admin)
      .send({
        decisions: [
          { kind: 'SHOP_PHOTO', status: 'NEEDS_FIX', reason: 'Papan nama tidak terlihat.' },
        ],
        action: 'APPROVE',
      })
      .expect(409);

    await http()
      .post(`/api/v1/admin/partner-applications/${start.body.applicationId}/review`)
      .set('Authorization', admin)
      .send({
        decisions: [
          { kind: 'KTP', status: 'ACCEPTED' },
          { kind: 'SHOP_PHOTO', status: 'NEEDS_FIX', reason: 'Papan nama warung tidak terlihat.' },
          { kind: 'BANK_ACCOUNT', status: 'ACCEPTED' },
        ],
        action: 'REQUEST_FIX',
      })
      .expect(200);
    const fixMail = await ctx.mail.waitFor(email, 'partner.needs_fix');
    expect(fixMail.html).toContain('Papan nama warung tidak terlihat.');

    // M15: hanya item yang ditandai bisa diperbaiki
    const needsFix = await http()
      .get('/api/v1/partners/me/application')
      .set('Authorization', token)
      .expect(200);
    expect(needsFix.body.status).toBe('NEEDS_FIX');
    const items = needsFix.body.items as {
      kind: string;
      status: string;
      reason: string;
      editable: boolean;
    }[];
    expect(items.find((i) => i.kind === 'SHOP_PHOTO')).toMatchObject({
      status: 'NEEDS_FIX',
      reason: 'Papan nama warung tidak terlihat.',
      editable: true,
    });
    expect(items.find((i) => i.kind === 'KTP')).toMatchObject({
      status: 'ACCEPTED',
      editable: false,
    });

    const sign = () =>
      http()
        .post('/api/v1/uploads/signature')
        .set('Authorization', token)
        .send({ purpose: 'PARTNER_DOCUMENT' });
    const ktpAgain = await fakeUpload(ctx, sign);
    await http()
      .put('/api/v1/partners/me/application/documents/KTP')
      .set('Authorization', token)
      .send({ publicId: ktpAgain })
      .expect(409);
    await http()
      .post('/api/v1/partners/me/application/resubmit')
      .set('Authorization', token)
      .expect(400);

    const newPhoto = await fakeUpload(ctx, sign);
    await http()
      .put('/api/v1/partners/me/application/documents/SHOP_PHOTO')
      .set('Authorization', token)
      .send({ publicId: newPhoto })
      .expect(200);
    const resub = await http()
      .post('/api/v1/partners/me/application/resubmit')
      .set('Authorization', token)
      .expect(200);
    expect(resub.body.status).toBe('REVIEW');

    // Berkas lama yang diganti dihapus dari Cloudinary (lewat antrean)
    await waitUntil(() => ctx.cloudinary.deleted.includes(docs.SHOP_PHOTO));

    // Setujui → warung aktif, email, audit
    await approve(ctx, admin, start.body.applicationId as string);
    await ctx.mail.waitFor(email, 'partner.approved');
    const prisma = ctx.app.get(PrismaService);
    const shop = await prisma.shop.findUniqueOrThrow({
      where: { ownerId: verified.body.user.id as string },
    });
    expect(shop.isActive).toBe(true);
    const audits = await prisma.auditLog.findMany({
      where: { entityId: start.body.applicationId as string },
    });
    expect(audits.map((a) => a.action).sort()).toEqual([
      'partner_application.approve',
      'partner_application.request_fix',
    ]);

    const final = await http()
      .get('/api/v1/partners/me/application')
      .set('Authorization', token)
      .expect(200);
    expect(final.body.status).toBe('ACTIVE');
  });

  it('kurir 5 langkah: kendaraan → wilayah kerja (1 utama + maks 2) → 4 dokumen → rekening; ganti wilayah di K14', async () => {
    const email = uniqueEmail('kurir');
    const start = await http()
      .post('/api/v1/partners/registrations')
      .send({
        type: 'COURIER',
        name: 'Andi P.',
        email,
        phone: '081322223333',
        password: TEST_PASSWORD,
        acceptTerms: true,
      })
      .expect(201);
    const reg = { 'X-Registration-Token': start.body.registrationToken as string };
    // GET /areas (10b): area aktif + layanan + jumlah kurir + "Butuh kurir"
    const areas = await http().get('/api/v1/areas').expect(200);
    type Area = {
      id: string;
      name: string;
      services: { food: boolean; parcel: boolean };
      courierCount: number;
      needsCouriers: boolean;
    };
    const byName = (n: string) => (areas.body as Area[]).find((a) => a.name === n)!;
    // Area seed (Jatinangor nonaktif); 'E2E Uji' ditambahkan setup e2e untuk titik uji.
    expect(
      (areas.body as Area[])
        .map((a) => a.name)
        .filter((n) => n !== 'E2E Uji')
        .sort(),
    ).toEqual(['Bandung Wetan', 'Cicendo', 'Cidadap', 'Coblong', 'Sukajadi']);
    expect(byName('Cidadap').services).toEqual({ food: true, parcel: false }); // "Makanan saja"
    expect(byName('Cicendo').needsCouriers).toBe(true);
    expect(byName('Coblong')).toMatchObject({
      needsCouriers: false,
      courierCount: expect.any(Number),
    });
    const coblong = byName('Coblong');
    const sukajadi = byName('Sukajadi');
    const cicendo = byName('Cicendo');
    const cidadap = byName('Cidadap');

    // Langkah merchant tidak berlaku untuk kurir
    await http()
      .put('/api/v1/partners/registrations/current/shop')
      .set(reg)
      .send({
        name: 'X Y',
        categorySlugs: ['jajanan'],
        address: 'Jl. A No 1',
        location: randomBase(),
        hours: [],
      })
      .expect(403);
    // Langkah 2 – kendaraan
    const v = await http()
      .put('/api/v1/partners/registrations/current/vehicle')
      .set(reg)
      .send({
        vehicleType: 'MOTOR',
        brand: 'Honda Beat',
        year: 2021,
        plate: 'd1234abc',
        color: 'Hitam',
      })
      .expect(200);
    expect(v.body.vehicle).toMatchObject({ plate: 'D 1234 ABC' });
    expect(v.body.missing).toContain('WORK_AREA');

    // Langkah 3 – wilayah kerja: validasi
    const workAreas = (body: object) =>
      http().put('/api/v1/partners/registrations/current/work-areas').set(reg).send(body);
    await workAreas({ primaryAreaId: coblong.id, additionalAreaIds: [coblong.id] }).expect(400); // utama = tambahan
    await workAreas({
      primaryAreaId: coblong.id,
      additionalAreaIds: [sukajadi.id, cicendo.id, cidadap.id],
    }).expect(400); // > 2 tambahan
    await workAreas({
      primaryAreaId: coblong.id,
      additionalAreaIds: [sukajadi.id, sukajadi.id],
    }).expect(400); // duplikat
    await workAreas({ primaryAreaId: 'cxxxxxxxxxxxxxxxxxxxxxxxx', additionalAreaIds: [] }).expect(
      400,
    ); // tidak aktif/ada
    const wa = await workAreas({
      primaryAreaId: coblong.id,
      additionalAreaIds: [sukajadi.id],
    }).expect(200);
    expect(wa.body.workAreas).toEqual({
      primary: { id: coblong.id, name: 'Coblong' },
      additional: [{ id: sukajadi.id, name: 'Sukajadi' }],
    });
    expect(wa.body.missing).not.toContain('WORK_AREA');

    // Dokumen merchant tidak relevan untuk kurir
    const wrongKind = await fakeUpload(ctx, () =>
      http().post('/api/v1/partners/registrations/current/uploads/signature').set(reg),
    );
    await http()
      .put('/api/v1/partners/registrations/current/documents/SHOP_PHOTO')
      .set(reg)
      .send({ publicId: wrongKind })
      .expect(400);

    for (const kind of ['KTP', 'SIM_C', 'STNK', 'SELFIE_KTP']) {
      const publicId = await fakeUpload(
        ctx,
        () => http().post('/api/v1/partners/registrations/current/uploads/signature').set(reg),
        {
          format: kind === 'STNK' ? 'pdf' : 'jpg',
        },
      );
      await http()
        .put(`/api/v1/partners/registrations/current/documents/${kind}`)
        .set(reg)
        .send({ publicId })
        .expect(200);
    }
    await http()
      .put('/api/v1/partners/registrations/current/bank-account')
      .set(reg)
      .send({ bank: 'GOPAY', accountNumber: '081322223333' })
      .expect(200);
    await http().post('/api/v1/partners/registrations/current/submit').set(reg).expect(202);

    // Setelah terverifikasi & disetujui: wilayah kerja bisa diganti kapan saja (K14), tercatat di audit
    const code = await ctx.mail.otpFor(email, 'auth.verify_email');
    const verified = await http().post('/api/v1/auth/otp/verify').send({ email, code }).expect(200);
    const token = `Bearer ${verified.body.accessToken as string}`;
    await approve(ctx, admin, start.body.applicationId as string);

    const mine = await http()
      .get('/api/v1/courier/work-areas')
      .set('Authorization', token)
      .expect(200);
    expect(mine.body).toMatchObject({
      primaryAreaId: coblong.id,
      additionalAreaIds: [sukajadi.id],
    });
    // Kurir aktif ikut terhitung di area utama & tambahannya
    const coblongNow = (mine.body.areas as Area[]).find((a) => a.id === coblong.id)!;
    expect(coblongNow.courierCount).toBeGreaterThanOrEqual(1);

    const changed = await http()
      .put('/api/v1/courier/work-areas')
      .set('Authorization', token)
      .send({ primaryAreaId: cicendo.id, additionalAreaIds: [coblong.id, cidadap.id] })
      .expect(200);
    expect(changed.body).toMatchObject({
      primaryAreaId: cicendo.id,
      additionalAreaIds: expect.arrayContaining([coblong.id, cidadap.id]),
    });
    const audit = await ctx.app.get(PrismaService).auditLog.findFirst({
      where: {
        entityType: 'courier',
        entityId: verified.body.user.id as string,
        action: 'courier.work_areas.update',
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.before).toMatchObject({ primaryAreaId: coblong.id });
    expect(audit?.after).toMatchObject({ primaryAreaId: cicendo.id });

    // Hanya kurir
    const merchant = await registerMerchant(ctx);
    await http().get('/api/v1/courier/work-areas').set('Authorization', merchant.token).expect(403);
  });

  describe('keamanan unggah', () => {
    it('purpose di luar peran → 403; berkas milik orang lain / terlalu besar / format salah → 400', async () => {
      const customer = await registerAndVerify(http, ctx.mail, 'uploader');
      const cToken = `Bearer ${customer.login.body.accessToken as string}`;
      const forbidden = await http()
        .post('/api/v1/uploads/signature')
        .set('Authorization', cToken)
        .send({ purpose: 'MENU_PHOTO' })
        .expect(403);
      expect(forbidden.body.code).toBe('UPLOAD_PURPOSE_FORBIDDEN');

      const m1 = await registerMerchant(ctx);
      const m2 = await registerMerchant(ctx);
      const sign = (t: string, purpose = 'PARTNER_DOCUMENT') =>
        http().post('/api/v1/uploads/signature').set('Authorization', t).send({ purpose });

      // Signature: parameter yang ditandatangani termasuk type & allowed_formats
      const sig = await sign(m1.token).expect(201);
      expect(sig.body.params).toMatchObject({
        type: 'authenticated',
        allowed_formats: 'jpg,jpeg,png,webp,pdf',
      });
      expect(sig.body.publicId).toContain(`/private/partner_document/${m1.userId}/`);
      expect(JSON.stringify(sig.body)).not.toContain(process.env.CLOUDINARY_API_SECRET!);

      // Belum benar-benar diunggah
      const notUploaded = await http()
        .put('/api/v1/merchant/shop/banner')
        .set('Authorization', m1.token)
        .send({ publicId: sig.body.publicId })
        .expect(400);
      expect(notUploaded.body.code).toBe('UPLOAD_INVALID');

      // publicId milik merchant lain
      const other = await fakeUpload(ctx, () => sign(m2.token, 'SHOP_BANNER'));
      await http()
        .put('/api/v1/merchant/shop/banner')
        .set('Authorization', m1.token)
        .send({ publicId: other })
        .expect(400);

      // Terlalu besar → ditolak & dihapus dari Cloudinary
      const big = await fakeUpload(ctx, () => sign(m1.token, 'SHOP_BANNER'), {
        bytes: 6 * 1024 * 1024,
      });
      const tooBig = await http()
        .put('/api/v1/merchant/shop/banner')
        .set('Authorization', m1.token)
        .send({ publicId: big })
        .expect(400);
      expect(tooBig.body.message).toContain('5 MB');
      await waitUntil(() => ctx.cloudinary.deleted.includes(big));

      // PDF tidak boleh untuk banner
      const pdf = await fakeUpload(ctx, () => sign(m1.token, 'SHOP_BANNER'), { format: 'pdf' });
      await http()
        .put('/api/v1/merchant/shop/banner')
        .set('Authorization', m1.token)
        .send({ publicId: pdf })
        .expect(400);

      // Sukses
      const ok = await fakeUpload(ctx, () => sign(m1.token, 'SHOP_BANNER'), { format: 'webp' });
      const shop = await http()
        .put('/api/v1/merchant/shop/banner')
        .set('Authorization', m1.token)
        .send({ publicId: ok })
        .expect(200);
      expect(shop.body.bannerUrl).toMatch(
        /^https:\/\/res\.cloudinary\.com\/test-cloud\/image\/upload\/f_auto,q_auto/,
      );
      // Dipakai dua kali → ditolak
      await http()
        .put('/api/v1/merchant/shop/banner')
        .set('Authorization', m1.token)
        .send({ publicId: ok })
        .expect(400);
    });

    it('token pendaftaran palsu → 401; admin endpoint untuk non-admin → 403', async () => {
      const r = await http()
        .get('/api/v1/partners/registrations/current')
        .set('X-Registration-Token', 'x'.repeat(43))
        .expect(401);
      expect(r.body.code).toBe('REGISTRATION_TOKEN_INVALID');
      const m = await registerMerchant(ctx);
      await http()
        .get('/api/v1/admin/partner-applications')
        .set('Authorization', m.token)
        .expect(403);
    });
  });
});

async function waitUntil(cond: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('Kondisi tidak terpenuhi');
    await new Promise((r) => setTimeout(r, 100));
  }
}
