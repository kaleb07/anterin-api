import type { Redis } from 'ioredis';
import request from 'supertest';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';
import { PartnerApplicationsService } from '@/modules/partners/partner-applications.service';
import { TEST_PASSWORD, registerAndVerify, uniqueEmail } from '../utils/auth-helpers';
import { createTestApp } from '../utils/create-test-app';
import {
  ALL_DAY,
  type Ctx,
  approve,
  attachPartnerDocs,
  createAdmin,
  fakeUpload,
  partnerDocSign,
  randomBase,
  registerMerchant,
  registerPartnerAccount,
  SETUP_TIMEOUT_MS,
} from '../utils/partner-helpers';

/** Titik di dalam area Coblong (seed) untuk toggle online kurir. */
const COBLONG_POINT = { lat: -6.89, lng: 107.615 };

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

  it('merchant: daftar akun → OTP → masuk (DRAFT, operasional terkunci) → lengkapi data → kirim → perbaikan → disetujui', async () => {
    const email = uniqueEmail('merchantflow');

    // 1. Daftar = akun saja → OTP langsung dikirim (tanpa token pendaftaran)
    const registered = await http()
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
    expect(registered.body).toMatchObject({ expiresInSec: 600, resendAfterSec: 45 });
    expect(registered.body.registrationToken).toBeUndefined();

    // Belum verifikasi → tidak bisa masuk
    const unverified = await http()
      .post('/api/v1/auth/login')
      .send({ email, password: TEST_PASSWORD, role: 'MERCHANT' })
      .expect(403);
    expect(unverified.body.code).toBe('EMAIL_UNVERIFIED');

    // 2. Verifikasi → langsung masuk dengan applicationStatus DRAFT (untuk redirect FE)
    const code = await ctx.mail.otpFor(email, 'auth.verify_email');
    const verified = await http().post('/api/v1/auth/otp/verify').send({ email, code }).expect(200);
    expect(verified.body.user).toMatchObject({
      role: 'MERCHANT',
      status: 'ACTIVE',
      applicationStatus: 'DRAFT',
    });
    const token = `Bearer ${verified.body.accessToken as string}`;
    const auth = { Authorization: token };
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ email, password: TEST_PASSWORD, role: 'MERCHANT' })
      .expect(200);
    expect(login.body.user.applicationStatus).toBe('DRAFT');
    expect((await http().get('/api/v1/me').set(auth).expect(200)).body.applicationStatus).toBe(
      'DRAFT',
    );

    // 3. Sebelum ACTIVE: buka toko, pesanan & tarik saldo → 403 PARTNER_NOT_APPROVED
    const locked = [
      http().patch('/api/v1/merchant/shop/status').set(auth).send({ opStatus: 'OPEN' }),
      http().get('/api/v1/merchant/orders/overview').set(auth),
      http()
        .post('/api/v1/wallet/withdrawals')
        .set(auth)
        .set('Idempotency-Key', 'wd-belum-aktif-0001')
        .send({ amount: 50_000, bankAccountId: 'cxxxxxxxxxxxxxxxxxxxxxxxx' }),
    ];
    for (const req of locked) {
      const r = await req.expect(403);
      expect(r.body).toMatchObject({
        code: 'PARTNER_NOT_APPROVED',
        details: { applicationStatus: 'DRAFT' },
      });
    }

    // 4. Kirim saat belum lengkap → 400 dengan daftar yang kurang
    const incomplete = await http()
      .post('/api/v1/partners/me/application/submit')
      .set(auth)
      .expect(400);
    expect(incomplete.body.code).toBe('APPLICATION_INCOMPLETE');
    expect(incomplete.body.details.missing).toEqual(
      expect.arrayContaining(['SHOP_DATA', 'KTP', 'SHOP_PHOTO', 'BANK_ACCOUNT']),
    );
    const draft = await http().get('/api/v1/partners/me/application').set(auth).expect(200);
    expect(draft.body).toMatchObject({ status: 'DRAFT', type: 'MERCHANT' });
    expect(draft.body.missing).toEqual(
      expect.arrayContaining(['SHOP_DATA', 'SHOP_LOCATION', 'KTP', 'SHOP_PHOTO', 'BANK_ACCOUNT']),
    );
    const applicationId = draft.body.id as string;

    // 5. Lengkapi data (tiap langkah tersimpan sendiri)
    await http()
      .put('/api/v1/partners/me/application/shop')
      .set(auth)
      .send({
        name: 'Bakso Mas Joko',
        categorySlugs: ['mie-bakso'],
        address: 'Jl. Sukajadi No. 88',
        location: randomBase(),
        hours: ALL_DAY,
      })
      .expect(200);
    const docs = await attachPartnerDocs(ctx, token, ['KTP', 'SHOP_PHOTO', 'NIB']);
    const bank = await http()
      .put('/api/v1/partners/me/application/bank-account')
      .set(auth)
      .send({ bank: 'BCA', accountNumber: '8830011102' })
      .expect(200);
    expect(bank.body.bankAccount).toMatchObject({
      accountNumberMasked: '••••1102',
      holderName: 'Joko Santoso',
    });
    expect(bank.body.missing).toEqual([]);

    // 6. Kirim untuk ditinjau (tanpa OTP) → REVIEW; kirim ulang → 409
    const otpMailsBefore = ctx.mail.count(email, 'auth.verify_email');
    const submitted = await http()
      .post('/api/v1/partners/me/application/submit')
      .set(auth)
      .expect(200);
    expect(submitted.body.status).toBe('REVIEW');
    expect(submitted.body.submittedAt).toBeTruthy();
    expect(ctx.mail.count(email, 'auth.verify_email')).toBe(otpMailsBefore);
    await http().post('/api/v1/partners/me/application/submit').set(auth).expect(409);

    // M14: ditinjau, dokumen bisa dilihat pemilik via URL privat, data terkunci
    const status = await http().get('/api/v1/partners/me/application').set(auth).expect(200);
    expect(status.body).toMatchObject({ status: 'REVIEW', type: 'MERCHANT' });
    expect(status.body.emailVerifiedAt).toBeTruthy();
    const ktp = (
      status.body.items as { kind: string; documentUrl: string; editable: boolean }[]
    ).find((i) => i.kind === 'KTP')!;
    expect(ktp.documentUrl).toContain('/image/download?');
    expect(ktp.documentUrl).toContain('type=authenticated');
    expect(ktp.editable).toBe(false);
    await http()
      .put('/api/v1/partners/me/application/bank-account')
      .set(auth)
      .send({ bank: 'BRI', accountNumber: '1234567890' })
      .expect(409);
    expect((await http().get('/api/v1/me').set(auth).expect(200)).body.applicationStatus).toBe(
      'REVIEW',
    );

    // A02: antrean & detail
    const list = await http()
      .get('/api/v1/admin/partner-applications?type=MERCHANT')
      .set('Authorization', admin)
      .expect(200);
    const row = (list.body.items as { id: string; displayName: string }[]).find(
      (i) => i.id === applicationId,
    );
    expect(row).toMatchObject({ displayName: 'Bakso Mas Joko', reviewProgress: '0/6' });

    // Minta perbaikan tanpa alasan → ditolak
    const noReason = await http()
      .post(`/api/v1/admin/partner-applications/${applicationId}/review`)
      .set('Authorization', admin)
      .send({ decisions: [{ kind: 'SHOP_PHOTO', status: 'NEEDS_FIX' }], action: 'REQUEST_FIX' })
      .expect(409);
    expect(noReason.body.code).toBe('REVIEW_INVALID');
    // Setujui padahal ada yang tidak sesuai → ditolak
    await http()
      .post(`/api/v1/admin/partner-applications/${applicationId}/review`)
      .set('Authorization', admin)
      .send({
        decisions: [
          { kind: 'SHOP_PHOTO', status: 'NEEDS_FIX', reason: 'Papan nama tidak terlihat.' },
        ],
        action: 'APPROVE',
      })
      .expect(409);

    await http()
      .post(`/api/v1/admin/partner-applications/${applicationId}/review`)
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
    const needsFix = await http().get('/api/v1/partners/me/application').set(auth).expect(200);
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

    const sign = partnerDocSign(ctx, token);
    const ktpAgain = await fakeUpload(ctx, sign);
    await http()
      .put('/api/v1/partners/me/application/documents/KTP')
      .set(auth)
      .send({ publicId: ktpAgain })
      .expect(409);
    await http().post('/api/v1/partners/me/application/resubmit').set(auth).expect(400);

    // Sebelum diperbaiki: belum ada item yang ditandai "sudah diperbaiki"
    expect(items.every((i) => !(i as { fixed?: boolean }).fixed)).toBe(true);

    const newPhoto = await fakeUpload(ctx, sign);
    const fixedRes = await http()
      .put('/api/v1/partners/me/application/documents/SHOP_PHOTO')
      .set(auth)
      .send({ publicId: newPhoto })
      .expect(200);
    // Hanya item yang diperbaiki yang fixed; item ACCEPTED / tidak ditandai tetap false
    const fixedFlags = Object.fromEntries(
      (fixedRes.body.items as { kind: string; fixed: boolean }[]).map((i) => [i.kind, i.fixed]),
    );
    expect(fixedFlags.SHOP_PHOTO).toBe(true);
    expect(Object.entries(fixedFlags).filter(([, f]) => f)).toEqual([['SHOP_PHOTO', true]]);
    const resub = await http()
      .post('/api/v1/partners/me/application/resubmit')
      .set(auth)
      .expect(200);
    expect(resub.body.status).toBe('REVIEW');

    // Berkas lama yang diganti dihapus dari Cloudinary (lewat antrean)
    await waitUntil(() => ctx.cloudinary.deleted.includes(docs.SHOP_PHOTO));

    // Setujui → warung aktif, email, audit, fitur operasional terbuka
    await approve(ctx, admin, applicationId);
    await ctx.mail.waitFor(email, 'partner.approved');
    const prisma = ctx.app.get(PrismaService);
    const shop = await prisma.shop.findUniqueOrThrow({
      where: { ownerId: verified.body.user.id as string },
    });
    expect(shop.isActive).toBe(true);
    const audits = await prisma.auditLog.findMany({ where: { entityId: applicationId } });
    expect(audits.map((a) => a.action).sort()).toEqual([
      'partner_application.approve',
      'partner_application.request_fix',
    ]);

    const final = await http().get('/api/v1/partners/me/application').set(auth).expect(200);
    expect(final.body.status).toBe('ACTIVE');
    expect((await http().get('/api/v1/me').set(auth).expect(200)).body.applicationStatus).toBe(
      'ACTIVE',
    );
    await http()
      .patch('/api/v1/merchant/shop/status')
      .set(auth)
      .send({ opStatus: 'OPEN' })
      .expect(200);
    await http().get('/api/v1/merchant/orders/overview').set(auth).expect(200);

    // Tidak ada sisa token pendaftaran lama di Redis
    const redis = ctx.app.get<Redis>(REDIS_CLIENT);
    expect(await redis.keys('partner:reg*')).toEqual([]);
  });

  it('kurir: akun → lengkapi data (kendaraan → wilayah kerja → dokumen → rekening) → kirim; online terkunci sampai disetujui; ganti wilayah di K14', async () => {
    const courier = await registerPartnerAccount(ctx, 'COURIER', {
      name: 'Andi P.',
      phone: '081322223333',
    });
    const auth = { Authorization: courier.token };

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
    // Area seed aktif ada, Jatinangor (nonaktif) tidak. Branch ci-* disalin dari dev, jadi area
    // tambahan buatan admin di dev (dan 'E2E Uji' dari setup) boleh ikut muncul.
    const areaNames = (areas.body as Area[]).map((a) => a.name);
    expect(areaNames).toEqual(
      expect.arrayContaining(['Bandung Wetan', 'Cicendo', 'Cidadap', 'Coblong', 'Sukajadi']),
    );
    expect(areaNames).not.toContain('Jatinangor');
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

    // Sebelum disetujui: online & tawaran order terkunci; offline tetap boleh
    const online = () =>
      http()
        .post('/api/v1/courier/status')
        .set(auth)
        .send({ online: true, location: COBLONG_POINT });
    const lockedOnline = await online().expect(403);
    expect(lockedOnline.body).toMatchObject({
      code: 'PARTNER_NOT_APPROVED',
      details: { applicationStatus: 'DRAFT' },
    });
    await http().get('/api/v1/courier/offers/current').set(auth).expect(403);
    await http().get('/api/v1/courier/orders').set(auth).expect(403);
    await http().post('/api/v1/courier/status').set(auth).send({ online: false }).expect(200);

    // Langkah merchant tidak berlaku untuk kurir
    await http()
      .put('/api/v1/partners/me/application/shop')
      .set(auth)
      .send({
        name: 'X Y',
        categorySlugs: ['jajanan'],
        address: 'Jl. A No 1',
        location: randomBase(),
        hours: [],
      })
      .expect(403);
    // Kendaraan
    const v = await http()
      .put('/api/v1/partners/me/application/vehicle')
      .set(auth)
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

    // Wilayah kerja: validasi
    const workAreas = (body: object) =>
      http().put('/api/v1/partners/me/application/work-areas').set(auth).send(body);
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
    const wrongKind = await fakeUpload(ctx, partnerDocSign(ctx, courier.token));
    await http()
      .put('/api/v1/partners/me/application/documents/SHOP_PHOTO')
      .set(auth)
      .send({ publicId: wrongKind })
      .expect(400);

    for (const kind of ['KTP', 'SIM_C', 'STNK', 'SELFIE_KTP']) {
      const publicId = await fakeUpload(ctx, partnerDocSign(ctx, courier.token), {
        format: kind === 'STNK' ? 'pdf' : 'jpg',
      });
      await http()
        .put(`/api/v1/partners/me/application/documents/${kind}`)
        .set(auth)
        .send({ publicId })
        .expect(200);
    }
    await http()
      .put('/api/v1/partners/me/application/bank-account')
      .set(auth)
      .send({ bank: 'GOPAY', accountNumber: '081322223333' })
      .expect(200);
    const submitted = await http()
      .post('/api/v1/partners/me/application/submit')
      .set(auth)
      .expect(200);
    expect(submitted.body).toMatchObject({ status: 'REVIEW', missing: [] });
    const inReview = await online().expect(403);
    expect(inReview.body.details.applicationStatus).toBe('REVIEW');

    // Disetujui → bisa online; wilayah kerja bisa diganti kapan saja (K14), tercatat di audit
    await approve(ctx, admin, courier.applicationId);
    const nowOnline = await online().expect(200);
    expect(nowOnline.body.online).toBe(true);
    await http().post('/api/v1/courier/status').set(auth).send({ online: false }).expect(200);

    const mine = await http().get('/api/v1/courier/work-areas').set(auth).expect(200);
    expect(mine.body).toMatchObject({
      primaryAreaId: coblong.id,
      additionalAreaIds: [sukajadi.id],
    });
    // Kurir aktif ikut terhitung di area utama & tambahannya
    const coblongNow = (mine.body.areas as Area[]).find((a) => a.id === coblong.id)!;
    expect(coblongNow.courierCount).toBeGreaterThanOrEqual(1);

    const changed = await http()
      .put('/api/v1/courier/work-areas')
      .set(auth)
      .send({ primaryAreaId: cicendo.id, additionalAreaIds: [coblong.id, cidadap.id] })
      .expect(200);
    expect(changed.body).toMatchObject({
      primaryAreaId: cicendo.id,
      additionalAreaIds: expect.arrayContaining([coblong.id, cidadap.id]),
    });
    const audit = await ctx.app.get(PrismaService).auditLog.findFirst({
      where: {
        entityType: 'courier',
        entityId: courier.userId,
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

  it('pengingat lengkapi pendaftaran: hari ke-2 & ke-7 untuk akun terverifikasi yang masih DRAFT, maks 2 kali; tidak dihapus otomatis', async () => {
    const prisma = ctx.app.get(PrismaService);
    const service = ctx.app.get(PartnerApplicationsService);
    const days = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);

    const stale = await registerPartnerAccount(ctx, 'COURIER');
    const fresh = await registerPartnerAccount(ctx, 'MERCHANT');
    await prisma.partnerApplication.update({
      where: { id: stale.applicationId },
      data: { createdAt: days(3) },
    });

    // Hari ke-2+: pengingat pertama berisi item yang masih kurang
    await service.remindStaleDrafts();
    const first = await ctx.mail.waitFor(stale.email, 'partner.complete_registration');
    expect(first.html).toContain('Data kendaraan');
    expect(first.html).toContain('Wilayah kerja');
    expect(ctx.mail.count(fresh.email, 'partner.complete_registration')).toBe(0);

    // Dijalankan lagi (mis. instance lain) → tidak terkirim dobel
    await service.remindStaleDrafts();
    expect(ctx.mail.count(stale.email, 'partner.complete_registration')).toBe(1);

    // ±5 hari setelah pengingat pertama → pengingat kedua; setelah itu berhenti
    await prisma.partnerApplication.update({
      where: { id: stale.applicationId },
      data: { draftRemindedAt: days(6) },
    });
    await service.remindStaleDrafts();
    await waitUntil(() => ctx.mail.count(stale.email, 'partner.complete_registration') === 2);
    await prisma.partnerApplication.update({
      where: { id: stale.applicationId },
      data: { draftRemindedAt: days(30) },
    });
    await service.remindStaleDrafts();
    await new Promise((r) => setTimeout(r, 500));
    expect(ctx.mail.count(stale.email, 'partner.complete_registration')).toBe(2);

    // Akun terverifikasi tidak ikut terhapus oleh job pembersih draft
    await service.purgeAbandonedDrafts(new Date());
    expect(await prisma.user.findUnique({ where: { id: stale.userId } })).not.toBeNull();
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
      // Folder Media Library per modul (asset_folder ikut ditandatangani); public_id + pemilik.
      const folder = sig.body.folder as string;
      expect(folder).toMatch(/^antarin\/[a-z]+\/partners\/partner_document$/);
      expect(sig.body.params.asset_folder).toBe(folder);
      expect(sig.body.publicId).toMatch(new RegExp(`^${folder}/${m1.userId}/[A-Za-z0-9_-]+$`));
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

    it('endpoint token pendaftaran lama sudah tidak ada (404); admin endpoint untuk non-admin → 403', async () => {
      await http()
        .get('/api/v1/partners/registrations/current')
        .set('X-Registration-Token', 'x'.repeat(43))
        .expect(404);
      await http().post('/api/v1/partners/registrations/current/submit').expect(404);
      const m = await registerMerchant(ctx);
      await http()
        .get('/api/v1/admin/partner-applications')
        .set('Authorization', m.token)
        .expect(403);
    });

    it('akun mitra yang tidak pernah memverifikasi email dihapus job pembersih', async () => {
      const email = uniqueEmail('tidakverif');
      await http()
        .post('/api/v1/partners/registrations')
        .send({
          type: 'COURIER',
          name: 'Belum Verifikasi',
          email,
          phone: '081377778888',
          password: TEST_PASSWORD,
          acceptTerms: true,
        })
        .expect(201);
      const prisma = ctx.app.get(PrismaService);
      expect(await prisma.user.findUnique({ where: { email } })).toMatchObject({
        status: 'UNVERIFIED',
      });
      await ctx.app.get(PartnerApplicationsService).purgeAbandonedDrafts(new Date());
      expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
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
