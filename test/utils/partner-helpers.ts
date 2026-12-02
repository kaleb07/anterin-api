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

/**
 * Daftar mitra = akun saja (alur 2026-11-30): POST /partners/registrations → OTP →
 * POST /auth/otp/verify → langsung masuk dengan `applicationStatus` DRAFT.
 */
export async function registerPartnerAccount(
  ctx: Ctx,
  type: 'MERCHANT' | 'COURIER',
  opts: { name?: string; phone?: string; email?: string } = {},
): Promise<RegisteredPartner> {
  const email = opts.email ?? uniqueEmail(type === 'MERCHANT' ? 'merchant' : 'kurir');
  await http(ctx)
    .post('/api/v1/partners/registrations')
    .send({
      type,
      name: opts.name ?? (type === 'MERCHANT' ? 'Pemilik Uji' : 'Andi Pratama'),
      email,
      phone: opts.phone ?? phone(),
      password: TEST_PASSWORD,
      acceptTerms: true,
    })
    .expect(201);
  const code = await ctx.mail.otpFor(email, 'auth.verify_email');
  const verified = await http(ctx)
    .post('/api/v1/auth/otp/verify')
    .send({ email, code })
    .expect(200);
  const token = `Bearer ${verified.body.accessToken as string}`;
  const app = await http(ctx)
    .get('/api/v1/partners/me/application')
    .set('Authorization', token)
    .expect(200);
  return {
    email,
    userId: verified.body.user.id as string,
    applicationId: app.body.id as string,
    token,
  };
}

/** Signature unggah dokumen mitra untuk akun yang sudah masuk. */
export const partnerDocSign = (ctx: Ctx, token: string) => () =>
  http(ctx)
    .post('/api/v1/uploads/signature')
    .set('Authorization', token)
    .send({ purpose: 'PARTNER_DOCUMENT' });

/** Tempel dokumen pendaftaran (unggah palsu + PUT documents/:kind). */
export async function attachPartnerDocs(
  ctx: Ctx,
  token: string,
  kinds: string[],
): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const kind of kinds) {
    ids[kind] = await fakeUpload(ctx, partnerDocSign(ctx, token));
    await http(ctx)
      .put(`/api/v1/partners/me/application/documents/${kind}`)
      .set('Authorization', token)
      .send({ publicId: ids[kind] })
      .expect(200);
  }
  return ids;
}

/**
 * Id kategori menu GLOBAL aktif (dikelola admin; daftar bawaan dari migrasi global_categories) lewat
 * GET /merchant/menu-categories. Tanpa `name` → kategori pertama.
 */
export async function menuCategoryId(ctx: Ctx, token: string, name?: string): Promise<string> {
  const res = await http(ctx)
    .get('/api/v1/merchant/menu-categories')
    .set('Authorization', token)
    .expect(200);
  const list = res.body as { id: string; name: string }[];
  const found = name ? list.find((c) => c.name === name) : list[0];
  if (!found) throw new Error(`Kategori menu "${name ?? '(pertama)'}" tidak ditemukan.`);
  return found.id;
}

/** Daftar merchant lewat API: akun → lengkapi data → kirim untuk ditinjau (status REVIEW). */
export async function registerMerchant(
  ctx: Ctx,
  opts: { name?: string; location?: { lat: number; lng: number }; categorySlugs?: string[] } = {},
): Promise<RegisteredPartner> {
  const account = await registerPartnerAccount(ctx, 'MERCHANT');
  const auth = { Authorization: account.token };

  await http(ctx)
    .put('/api/v1/partners/me/application/shop')
    .set(auth)
    .send({
      name: opts.name ?? 'Warung Uji',
      categorySlugs: opts.categorySlugs ?? ['mie-bakso'],
      address: 'Jl. Uji No. 1',
      location: opts.location ?? randomBase(),
      hours: ALL_DAY,
    })
    .expect(200);
  await attachPartnerDocs(ctx, account.token, ['KTP', 'SHOP_PHOTO']);
  await http(ctx)
    .put('/api/v1/partners/me/application/bank-account')
    .set(auth)
    .send({ bank: 'BRI', accountNumber: '0021014521' })
    .expect(200);
  await http(ctx).post('/api/v1/partners/me/application/submit').set(auth).expect(200);
  return account;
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
  const courierPhone = phone();
  const account = await registerPartnerAccount(ctx, 'COURIER', {
    name: opts.name,
    phone: courierPhone,
  });
  const auth = { Authorization: account.token };
  const plateNo = String(1000 + Math.floor(Math.random() * 8999));
  await http(ctx)
    .put('/api/v1/partners/me/application/vehicle')
    .set(auth)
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
    .put('/api/v1/partners/me/application/work-areas')
    .set(auth)
    .send({ primaryAreaId: areas.find((a) => a.name === 'Coblong')!.id, additionalAreaIds: [] })
    .expect(200);
  await attachPartnerDocs(ctx, account.token, ['KTP', 'SIM_C', 'STNK', 'SELFIE_KTP']);
  await http(ctx)
    .put('/api/v1/partners/me/application/bank-account')
    .set(auth)
    .send({ bank: 'GOPAY', accountNumber: courierPhone })
    .expect(200);
  await http(ctx).post('/api/v1/partners/me/application/submit').set(auth).expect(200);
  await approve(ctx, adminToken, account.applicationId);
  return { ...account, phone: courierPhone };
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
