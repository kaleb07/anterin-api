import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { registerAndVerify } from '../utils/auth-helpers';
import { createTestApp } from '../utils/create-test-app';
import { type Ctx, SETUP_TIMEOUT_MS, createAdmin, randomBase } from '../utils/partner-helpers';

/** Kotak [minLng, minLat, maxLng, maxLat] → GeoJSON Polygon (lng, lat). */
const box = (minLng: number, minLat: number, maxLng: number, maxLat: number) => ({
  type: 'Polygon',
  coordinates: [
    [
      [minLng, minLat],
      [maxLng, minLat],
      [maxLng, maxLat],
      [minLng, maxLat],
      [minLng, minLat],
    ],
  ],
});

// Wilayah uji terpencil (Maluku Utara) — jauh dari seed Bandung/Jatinangor, Sumba & "E2E Uji" (Flores).
const SUFFIX = randomUUID().slice(0, 6);
const AREA_T = box(127.3, 0.75, 127.4, 0.85); // diaktifkan belakangan (nonaktif → aktif)
const AREA_H = box(127.6, 0.55, 127.7, 0.65); // dibuat langsung aktif
const P_OLD = { lat: 0.95, lng: 127.35 }; // di luar semua area
const P_T = { lat: 0.8, lng: 127.35 }; // di dalam AREA_T
const P_H = { lat: 0.6, lng: 127.65 }; // di dalam AREA_H
const P_FAR = { lat: 1.2, lng: 127.9 }; // tetap di luar semua area

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Daftar tunggu area 01d (e2e)', () => {
  let ctx: Ctx;
  let admin: string;
  const http = () => request(ctx.app.getHttpServer());
  const prisma = () => ctx.app.get(PrismaService);
  const customers: { token: string; email: string }[] = [];

  async function customer(prefix: string) {
    const { email, login } = await registerAndVerify(http, ctx.mail, prefix);
    const c = { token: `Bearer ${login.body.accessToken as string}`, email };
    customers.push(c);
    return c;
  }

  const join = (token: string, body: object) =>
    http().post('/api/v1/areas/waitlist').set('Authorization', token).send(body);

  async function areaNotifications(token: string) {
    const res = await http()
      .get('/api/v1/notifications?limit=50')
      .set('Authorization', token)
      .expect(200);
    return (res.body.items as { type: string }[]).filter((n) => n.type === 'area.available') as {
      type: string;
      category: string;
      title: string;
      body: string;
      data: Record<string, unknown>;
    }[];
  }

  /** Notifikasi dikirim di latar belakang setelah admin menyimpan → tunggu sebentar. */
  async function waitForAreaNotifications(token: string, n: number) {
    for (let i = 0; i < 40; i++) {
      const items = await areaNotifications(token);
      if (items.length >= n) return items;
      await sleep(250);
    }
    return areaNotifications(token);
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await createAdmin(ctx);
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    await prisma().serviceArea.updateMany({
      where: { name: { endsWith: SUFFIX } },
      data: { active: false },
    });
    await ctx?.app.close();
  });

  it('butuh login pelanggan; GET /areas tetap publik', async () => {
    await http().get('/api/v1/areas').expect(200);
    await http().get('/api/v1/areas/check?lat=0.95&lng=127.35').expect(200);
    await http().get('/api/v1/areas/waitlist').expect(401);
    await http().delete('/api/v1/areas/waitlist').expect(401);
    await http().get('/api/v1/areas/waitlist').set('Authorization', admin).expect(403);
  });

  it('daftar, ganti titik (upsert), validasi, 409 bila sudah tersedia, batal idempoten', async () => {
    const c = await customer('waitlist');
    expect(
      (await http().get('/api/v1/areas/waitlist').set('Authorization', c.token).expect(200)).body,
    ).toEqual({ entry: null });

    await join(c.token, { lat: 91, lng: 127 }).expect(400);
    await join(c.token, { ...P_OLD, label: 'x'.repeat(121) }).expect(400);

    // Titik acak di area aktif "E2E Uji" → sudah tersedia
    const inside = await join(c.token, { ...randomBase(), label: 'Flores' }).expect(409);
    expect(inside.body).toMatchObject({
      code: 'AREA_ALREADY_AVAILABLE',
      details: { area: { name: 'E2E Uji', city: 'Uji' } },
    });
    expect(typeof inside.body.details.area.id).toBe('string');

    const first = await join(c.token, { ...P_OLD, label: '  Ternate Utara  ' }).expect(200);
    expect(first.body).toMatchObject({ ...P_OLD, label: 'Ternate Utara', notifiedAt: null });
    expect(Date.parse(first.body.createdAt)).not.toBeNaN();

    // Panggilan ulang mengganti titik & label (satu baris per user)
    const second = await join(c.token, { ...P_T, label: '' }).expect(200);
    expect(second.body).toMatchObject({ ...P_T, label: null, notifiedAt: null });
    const got = await http()
      .get('/api/v1/areas/waitlist')
      .set('Authorization', c.token)
      .expect(200);
    expect(got.body.entry).toMatchObject({ ...P_T, label: null, notifiedAt: null });

    await http().delete('/api/v1/areas/waitlist').set('Authorization', c.token).expect(204);
    await http().delete('/api/v1/areas/waitlist').set('Authorization', c.token).expect(204);
    expect(
      (await http().get('/api/v1/areas/waitlist').set('Authorization', c.token).expect(200)).body,
    ).toEqual({ entry: null });
  });

  it('area diaktifkan / dibuat aktif → notifikasi in-app sekali (tanpa email), titik di luar tidak', async () => {
    const a = await customer('wl-aktif');
    const b = await customer('wl-baru');
    const far = await customer('wl-jauh');
    await join(a.token, { ...P_T, label: 'Ternate Tengah' }).expect(200);
    await join(b.token, P_H).expect(200);
    await join(far.token, P_FAR).expect(200);
    const mailsBefore = customers.map((c) => ctx.mail.count(c.email));

    // Dibuat nonaktif → belum ada notifikasi
    const t = await http()
      .post('/api/v1/admin/areas')
      .set('Authorization', admin)
      .send({
        name: `Ternate ${SUFFIX}`,
        city: 'Kota Ternate',
        polygon: AREA_T,
        active: false,
        services: { food: true, parcel: false },
      })
      .expect(201);
    await sleep(1_000);
    expect(await areaNotifications(a.token)).toHaveLength(0);

    // nonaktif → aktif
    await http()
      .patch(`/api/v1/admin/areas/${t.body.id}`)
      .set('Authorization', admin)
      .send({ active: true })
      .expect(200);
    const [n] = await waitForAreaNotifications(a.token, 1);
    expect(n).toMatchObject({
      category: 'SYSTEM',
      type: 'area.available',
      title: `Antarin sudah tersedia di Ternate ${SUFFIX}`,
      body: 'Kamu sekarang bisa pesan makanan di sekitar Ternate Tengah.',
      data: { areaId: t.body.id, areaName: `Ternate ${SUFFIX}`, city: 'Kota Ternate' },
    });
    const entryA = (
      await http().get('/api/v1/areas/waitlist').set('Authorization', a.token).expect(200)
    ).body.entry;
    expect(entryA.notifiedAt).not.toBeNull();

    // Geser batas (tetap aktif, tetap memuat titik) → tidak ada notifikasi ganda
    await http()
      .patch(`/api/v1/admin/areas/${t.body.id}`)
      .set('Authorization', admin)
      .send({ polygon: box(127.29, 0.74, 127.41, 0.86) })
      .expect(200);
    await http()
      .patch(`/api/v1/admin/areas/${t.body.id}`)
      .set('Authorization', admin)
      .send({ active: true, needsCouriers: true })
      .expect(200);
    await sleep(1_500);
    expect(await areaNotifications(a.token)).toHaveLength(1);

    // Sekarang titik sudah tersedia → mendaftar lagi ditolak
    expect((await join(a.token, P_T).expect(409)).body.code).toBe('AREA_ALREADY_AVAILABLE');

    // Area dibuat langsung aktif → pelanggan B diberi tahu (label kosong → nama area)
    const h = await http()
      .post('/api/v1/admin/areas')
      .set('Authorization', admin)
      .send({ name: `Halmahera ${SUFFIX}`, city: 'Halmahera Barat', polygon: AREA_H, active: true })
      .expect(201);
    const [nb] = await waitForAreaNotifications(b.token, 1);
    expect(nb).toMatchObject({
      title: `Antarin sudah tersedia di Halmahera ${SUFFIX}`,
      body: `Kamu sekarang bisa pesan makanan dan kirim barang di sekitar Halmahera ${SUFFIX}.`,
      data: { areaId: h.body.id, areaName: `Halmahera ${SUFFIX}`, city: 'Halmahera Barat' },
    });

    // Titik di luar kedua area tetap menunggu
    expect(await areaNotifications(far.token)).toHaveLength(0);
    expect(
      (await http().get('/api/v1/areas/waitlist').set('Authorization', far.token).expect(200)).body
        .entry.notifiedAt,
    ).toBeNull();
    expect(await areaNotifications(a.token)).toHaveLength(1);

    // Hanya in-app: tidak ada email baru
    await sleep(500);
    expect(customers.map((c) => ctx.mail.count(c.email))).toEqual(mailsBefore);
  });

  it('skema: unik per user, FK ON DELETE CASCADE, indeks GIST', async () => {
    const fk = await prisma().$queryRaw<{ deltype: string }[]>`
      SELECT confdeltype::text AS deltype FROM pg_constraint
      WHERE conname = 'area_waitlist_user_id_fkey'`;
    expect(fk).toEqual([{ deltype: 'c' }]);
    const idx = await prisma().$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'area_waitlist'`;
    expect(idx.find((i) => i.indexname === 'area_waitlist_location_gist')?.indexdef).toMatch(
      /gist/i,
    );
    expect(idx.find((i) => i.indexname === 'area_waitlist_user_id_key')?.indexdef).toMatch(
      /UNIQUE/,
    );
  });
});
