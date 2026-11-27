import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { PasswordService } from '@/modules/auth/password.service';
import type { FakeCloudinary } from './fake-cloudinary';
import type { MailCapture } from './mail-capture';
import { TEST_PASSWORD, uniqueEmail } from './auth-helpers';

export interface Ctx {
  app: NestExpressApplication;
  mail: MailCapture;
  cloudinary: FakeCloudinary;
}

const http = (ctx: Ctx) => request(ctx.app.getHttpServer());

/** Setup e2e yang mendaftarkan beberapa mitra lewat API sungguhan (Neon jarak jauh) butuh waktu lebih. */
export const SETUP_TIMEOUT_MS = 180_000;

/** Buka setiap hari 00:00–23:59 WIB agar test tidak bergantung jam berjalan. */
export const ALL_DAY = [1, 2, 3, 4, 5, 6, 7].map((d) => ({
  dayOfWeek: d,
  open: '00:00',
  close: '23:59',
}));

/** Titik acak di area terpencil (Flores) agar tidak bertabrakan dengan data dev/seed. */
export function randomBase(): { lat: number; lng: number } {
  return { lat: -8.6 + Math.random() * 0.4, lng: 121.0 + Math.random() * 0.4 };
}

/** Geser titik ~`km` ke utara. */
export function offsetKm(p: { lat: number; lng: number }, km: number) {
  return { lat: p.lat + km / 111, lng: p.lng };
}

let phoneSeq = 0;
const phone = () => `0813${String(40000000 + ++phoneSeq + Math.floor(Math.random() * 1e6))}`;

/** Unggah palsu: minta signature lalu "unggah" ke FakeCloudinary. */
export async function fakeUpload(
  ctx: Ctx,
  sign: () => request.Test,
  file: { format?: string; bytes?: number; etag?: string } = {},
): Promise<string> {
  const sig = await sign().expect(201);
  ctx.cloudinary.upload(sig.body as { publicId: string; type: string }, file);
  return (sig.body as { publicId: string }).publicId;
}

export interface RegisteredPartner {
  email: string;
  userId: string;
  applicationId: string;
  token: string;
}

/** Daftar merchant lewat API sampai login (status REVIEW). */
export async function registerMerchant(
  ctx: Ctx,
  opts: { name?: string; location?: { lat: number; lng: number }; categorySlugs?: string[] } = {},
): Promise<RegisteredPartner> {
  const email = uniqueEmail('merchant');
  const start = await http(ctx)
    .post('/api/v1/partners/registrations')
    .send({
      type: 'MERCHANT',
      name: 'Pemilik Uji',
      email,
      phone: phone(),
      password: TEST_PASSWORD,
      acceptTerms: true,
    })
    .expect(201);
  const reg = { 'X-Registration-Token': start.body.registrationToken as string };

  await http(ctx)
    .put('/api/v1/partners/registrations/current/shop')
    .set(reg)
    .send({
      name: opts.name ?? 'Warung Uji',
      categorySlugs: opts.categorySlugs ?? ['mie-bakso'],
      address: 'Jl. Uji No. 1',
      location: opts.location ?? randomBase(),
      hours: ALL_DAY,
    })
    .expect(200);

  for (const kind of ['KTP', 'SHOP_PHOTO']) {
    const publicId = await fakeUpload(ctx, () =>
      http(ctx).post('/api/v1/partners/registrations/current/uploads/signature').set(reg),
    );
    await http(ctx)
      .put(`/api/v1/partners/registrations/current/documents/${kind}`)
      .set(reg)
      .send({ publicId })
      .expect(200);
  }
  await http(ctx)
    .put('/api/v1/partners/registrations/current/bank-account')
    .set(reg)
    .send({ bank: 'BRI', accountNumber: '0021014521' })
    .expect(200);
  await http(ctx).post('/api/v1/partners/registrations/current/submit').set(reg).expect(202);

  const code = await ctx.mail.otpFor(email, 'auth.verify_email');
  const verified = await http(ctx)
    .post('/api/v1/auth/otp/verify')
    .send({ email, code })
    .expect(200);
  return {
    email,
    userId: verified.body.user.id as string,
    applicationId: start.body.applicationId as string,
    token: `Bearer ${verified.body.accessToken as string}`,
  };
}

export async function createAdmin(ctx: Ctx): Promise<string> {
  const email = uniqueEmail('admin');
  await ctx.app.get(PrismaService).user.create({
    data: {
      role: 'ADMIN',
      status: 'ACTIVE',
      name: 'Admin Uji',
      email,
      passwordHash: await ctx.app.get(PasswordService).hash(TEST_PASSWORD),
      emailVerifiedAt: new Date(),
    },
  });
  const login = await http(ctx)
    .post('/api/v1/auth/login')
    .send({ email, password: TEST_PASSWORD, role: 'ADMIN' })
    .expect(200);
  return `Bearer ${login.body.accessToken as string}`;
}

/** Admin menilai semua item "Sesuai" lalu "Setujui & aktifkan". */
export async function approve(ctx: Ctx, adminToken: string, applicationId: string): Promise<void> {
  const detail = await http(ctx)
    .get(`/api/v1/admin/partner-applications/${applicationId}`)
    .set('Authorization', adminToken)
    .expect(200);
  const decisions = (detail.body.items as { kind: string; provided: boolean }[])
    .filter((i) => i.provided)
    .map((i) => ({ kind: i.kind, status: 'ACCEPTED' }));
  await http(ctx)
    .post(`/api/v1/admin/partner-applications/${applicationId}/review`)
    .set('Authorization', adminToken)
    .send({ decisions, action: 'APPROVE' })
    .expect(200);
}

/** Kurir aktif (disetujui admin) dengan wilayah kerja Coblong. */
export async function activeCourier(
  ctx: Ctx,
  adminToken: string,
  opts: { name?: string } = {},
): Promise<RegisteredPartner & { phone: string }> {
  const email = uniqueEmail('kurir');
  const courierPhone = phone();
  const start = await http(ctx)
    .post('/api/v1/partners/registrations')
    .send({
      type: 'COURIER',
      name: opts.name ?? 'Andi Pratama',
      email,
      phone: courierPhone,
      password: TEST_PASSWORD,
      acceptTerms: true,
    })
    .expect(201);
  const reg = { 'X-Registration-Token': start.body.registrationToken as string };
  const plateNo = String(1000 + Math.floor(Math.random() * 8999));
  await http(ctx)
    .put('/api/v1/partners/registrations/current/vehicle')
    .set(reg)
    .send({
      vehicleType: 'MOTOR',
      brand: 'Honda Beat',
      year: 2021,
      plate: `d${plateNo}xy`,
      color: 'Hitam',
    })
    .expect(200);
  const areas = (await http(ctx).get('/api/v1/areas').expect(200)).body as {
    id: string;
    name: string;
  }[];
  await http(ctx)
    .put('/api/v1/partners/registrations/current/work-areas')
    .set(reg)
    .send({ primaryAreaId: areas.find((a) => a.name === 'Coblong')!.id, additionalAreaIds: [] })
    .expect(200);
  for (const kind of ['KTP', 'SIM_C', 'STNK', 'SELFIE_KTP']) {
    const publicId = await fakeUpload(ctx, () =>
      http(ctx).post('/api/v1/partners/registrations/current/uploads/signature').set(reg),
    );
    await http(ctx)
      .put(`/api/v1/partners/registrations/current/documents/${kind}`)
      .set(reg)
      .send({ publicId })
      .expect(200);
  }
  await http(ctx)
    .put('/api/v1/partners/registrations/current/bank-account')
    .set(reg)
    .send({ bank: 'GOPAY', accountNumber: courierPhone })
    .expect(200);
  await http(ctx).post('/api/v1/partners/registrations/current/submit').set(reg).expect(202);
  const code = await ctx.mail.otpFor(email, 'auth.verify_email');
  const verified = await http(ctx)
    .post('/api/v1/auth/otp/verify')
    .send({ email, code })
    .expect(200);
  await approve(ctx, adminToken, start.body.applicationId as string);
  return {
    email,
    phone: courierPhone,
    userId: verified.body.user.id as string,
    applicationId: start.body.applicationId as string,
    token: `Bearer ${verified.body.accessToken as string}`,
  };
}

/** Merchant aktif (sudah disetujui) dan siap dipakai test katalog. */
export async function activeMerchant(
  ctx: Ctx,
  adminToken: string,
  opts: Parameters<typeof registerMerchant>[1] = {},
): Promise<RegisteredPartner> {
  const m = await registerMerchant(ctx, opts);
  await approve(ctx, adminToken, m.applicationId);
  return m;
}
