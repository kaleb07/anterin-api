/**
 * Seed data demo sesuai desain (Fase 11): Sinta (pelanggan), Bakmi Jaya / Kopi Senja / Warung Bu Sri
 * (warung), Andi P. & Budi S. (kurir), Rina (admin), pesanan ANT-2381 / ANT-2392, kiriman ANT-2402,
 * dan riwayat ANT-2375 — semuanya di area Bandung.
 *
 * - Idempoten: id tetap + upsert; pesanan/jurnal hanya dibuat bila belum ada (dijalankan ulang aman).
 * - Saldo HANYA lewat jurnal seimbang (trigger DB menolak ubah saldo langsung): top up disetujui,
 *   dana ditahan saat pesanan, settlement saat selesai — sama seperti alur aplikasi.
 * - Semua data fiktif (email @example.com, nomor +62812000000xx).
 * - Sandi semua akun demo = `SEED_DEMO_PASSWORD` dari .env (tidak pernah ditulis di repo, karena branch
 *   `dev` juga dipakai API di Render). Seed ulang menyamakan sandi akun demo dengan nilai itu
 *   (sesi lama dicabut bila berubah) — cara mengganti/rotasi sandi demo.
 * - Menolak berjalan saat NODE_ENV=production.
 *
 * Jalankan: `pnpm db:seed` (memakai DIRECT_URL dari .env = branch Neon `dev`).
 */
import { existsSync } from 'node:fs';
import { hash, verify } from '@node-rs/argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { encryptAesGcm, randomNumericCode } from '../src/common/utils/crypto';
import {
  PrismaClient,
  type JournalType,
  type OrderStatus,
  type ParcelStatus,
  type Prisma,
} from '../src/infrastructure/prisma/generated/client';
import { splitOrder } from '../src/modules/orders/order-settlement';

type Tx = Prisma.TransactionClient;

if (existsSync('.env')) process.loadEnvFile('.env');

/** Sandi demo dari env; aturan sandi aplikasi (huruf + angka) dengan panjang minimal 12. */
function demoPassword(): string {
  const value = process.env.SEED_DEMO_PASSWORD ?? '';
  if (value.length < 12 || value.length > 128 || !/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) {
    throw new Error(
      'SEED_DEMO_PASSWORD wajib di .env: 12–128 karakter, kombinasi huruf dan angka (lihat README).',
    );
  }
  return value;
}

/** Akun sistem dari migrasi wallet_ledger. */
const SYSTEM = {
  ADMIN_BANK: 'cledgeradminbank000000001',
  COMMISSION: 'cledgercommission00000001',
} as const;

/** Area dari migrasi partners_catalog. */
const AREA = {
  coblong: 'c0mwynsm3e16r2im7u2tomr1l',
  sukajadi: 'c0mwynsm3e1m7xu9a5w0w6c3i',
} as const;

const CATEGORY = {
  mieBakso: 'c0mwynsm3e3r8sydr8xvze6vc',
  kopiMinuman: 'c0mwynsm3e2rp9g6jej288o36',
  rotiKue: 'c0mwynsm3e3ufox95dxnodq23',
  makananBerat: 'c0mwynsm3d22kvpppy3o4f2ks',
} as const;

/** Id tetap bergaya cuid (25 karakter) → upsert idempoten & lolos ParseCuidPipe. */
function sid(key: string): string {
  const body = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (body.length > 20) throw new Error(`seed id terlalu panjang: ${key}`);
  return `cseed${body.padEnd(20, '0')}`;
}

const ID = {
  admin: sid('adminrina'),
  sinta: sid('sinta'),
  bakmiOwner: sid('ownbakmijaya'),
  kopiOwner: sid('ownkopisenja'),
  busriOwner: sid('ownbusri'),
  andi: sid('kurirandi'),
  budi: sid('kurirbudi'),
  bakmiShop: sid('shopbakmijaya'),
  kopiShop: sid('shopkopisenja'),
  busriShop: sid('shopbusri'),
  bakmiPromo: sid('promobakmi10'),
  ongkirPromo: sid('promoongkir3k'),
} as const;

interface Point {
  lat: number;
  lng: number;
}

/** Titik di dalam poligon area seed (Coblong 107.600–107.640, Sukajadi 107.570–107.600). */
const PLACE = {
  bakmiJaya: { lat: -6.8912, lng: 107.6172 }, // Jl. Dipatiukur 30 — Coblong
  kopiSenja: { lat: -6.8853, lng: 107.6136 }, // Jl. Ir. H. Juanda (Dago) — Coblong
  buSri: { lat: -6.8884, lng: 107.5905 }, // Jl. Sukajadi — Sukajadi
  kosMelati: { lat: -6.8871, lng: 107.5882 }, // Jl. Melati No. 12 — Sukajadi
  kampusItb: { lat: -6.8916, lng: 107.6107 }, // Jl. Ganesha No. 10 — Coblong
  rumahIbu: { lat: -6.8936, lng: 107.6163 }, // Jl. Dipatiukur No. 5 — Coblong
} satisfies Record<string, Point>;

const minutesAgo = (now: Date, m: number) => new Date(now.getTime() - m * 60_000);

// ───────────────────────────── Pengguna ─────────────────────────────

interface SeedUser {
  id: string;
  role: 'CUSTOMER' | 'MERCHANT' | 'COURIER' | 'ADMIN';
  name: string;
  email: string;
  phone: string;
}

const USERS: SeedUser[] = [
  {
    id: ID.admin,
    role: 'ADMIN',
    name: 'Rina Admin',
    email: 'rina.admin@example.com',
    phone: '+6281200000099',
  },
  {
    id: ID.sinta,
    role: 'CUSTOMER',
    name: 'Sinta Rahma',
    email: 'sinta@example.com',
    phone: '+6281200000001',
  },
  {
    id: ID.bakmiOwner,
    role: 'MERCHANT',
    name: 'Pak Hendra (Bakmi Jaya)',
    email: 'bakmijaya@example.com',
    phone: '+6281200000011',
  },
  {
    id: ID.kopiOwner,
    role: 'MERCHANT',
    name: 'Laras (Kopi Senja)',
    email: 'kopisenja@example.com',
    phone: '+6281200000012',
  },
  {
    id: ID.busriOwner,
    role: 'MERCHANT',
    name: 'Bu Sri',
    email: 'warungbusri@example.com',
    phone: '+6281200000013',
  },
  {
    id: ID.andi,
    role: 'COURIER',
    name: 'Andi P.',
    email: 'andi.kurir@example.com',
    phone: '+6281200000021',
  },
  {
    id: ID.budi,
    role: 'COURIER',
    name: 'Budi S.',
    email: 'budi.kurir@example.com',
    phone: '+6281200000022',
  },
];

async function seedUsers(prisma: PrismaClient, now: Date, password: string): Promise<void> {
  // argon2id dengan parameter yang sama dengan PasswordService.
  const passwordHash = await hash(password, {
    algorithm: 2,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
  });
  for (const u of USERS) {
    const existing = await prisma.user.findUnique({
      where: { email: u.email },
      select: { id: true, passwordHash: true },
    });
    if (!existing) {
      await prisma.user.create({
        data: { ...u, status: 'ACTIVE', passwordHash, emailVerifiedAt: now },
      });
      continue;
    }
    const same = await verify(existing.passwordHash, password).catch(() => false);
    await prisma.$transaction([
      prisma.user.update({
        where: { id: existing.id },
        data: {
          name: u.name,
          phone: u.phone,
          role: u.role,
          status: 'ACTIVE',
          // Sandi berubah → token lama tidak berlaku & refresh token dicabut.
          ...(same ? {} : { passwordHash, passwordChangedAt: now }),
        },
      }),
      ...(same
        ? []
        : [
            prisma.refreshToken.updateMany({
              where: { userId: existing.id, revokedAt: null },
              data: { revokedAt: now },
            }),
          ]),
    ]);
  }
}

// ───────────────────────────── Mitra ─────────────────────────────

const MERCHANT_ITEMS = ['KTP', 'SHOP_PHOTO', 'MENU_PHOTO', 'SHOP_DATA', 'SHOP_LOCATION'] as const;
const COURIER_ITEMS = ['KTP', 'SIM_C', 'STNK', 'SELFIE_KTP', 'VEHICLE_DATA'] as const;

async function seedPartners(prisma: PrismaClient, now: Date): Promise<void> {
  const partners: {
    userId: string;
    type: 'MERCHANT' | 'COURIER';
    vehicle?: { brand: string; year: number; plate: string; color: string };
    areas?: { id: string; primary: boolean }[];
  }[] = [
    { userId: ID.bakmiOwner, type: 'MERCHANT' },
    { userId: ID.kopiOwner, type: 'MERCHANT' },
    { userId: ID.busriOwner, type: 'MERCHANT' },
    {
      userId: ID.andi,
      type: 'COURIER',
      vehicle: { brand: 'Honda Beat', year: 2021, plate: 'D 4821 XY', color: 'Hitam' },
      areas: [
        { id: AREA.coblong, primary: true },
        { id: AREA.sukajadi, primary: false },
      ],
    },
    {
      userId: ID.budi,
      type: 'COURIER',
      vehicle: { brand: 'Yamaha Mio', year: 2020, plate: 'D 3321 AB', color: 'Merah' },
      areas: [
        { id: AREA.sukajadi, primary: true },
        { id: AREA.coblong, primary: false },
      ],
    },
  ];

  for (const p of partners) {
    const vehicle = p.vehicle
      ? {
          vehicleType: 'MOTOR' as const,
          vehicleBrand: p.vehicle.brand,
          vehicleYear: p.vehicle.year,
          vehiclePlate: p.vehicle.plate,
          vehicleColor: p.vehicle.color,
        }
      : {};
    const app = await prisma.partnerApplication.upsert({
      where: { userId: p.userId },
      create: {
        userId: p.userId,
        type: p.type,
        status: 'ACTIVE',
        submittedAt: minutesAgo(now, 60 * 24 * 30),
        reviewedAt: minutesAgo(now, 60 * 24 * 29),
        reviewedById: ID.admin,
        ...vehicle,
      },
      update: { status: 'ACTIVE', ...vehicle },
    });
    const kinds = p.type === 'MERCHANT' ? MERCHANT_ITEMS : COURIER_ITEMS;
    for (const kind of kinds) {
      await prisma.applicationItem.upsert({
        where: { applicationId_kind: { applicationId: app.id, kind } },
        create: { applicationId: app.id, kind, status: 'ACCEPTED', reviewedAt: app.reviewedAt },
        update: {},
      });
    }
    for (const a of p.areas ?? []) {
      await prisma.courierWorkArea.upsert({
        where: { courierId_areaId: { courierId: p.userId, areaId: a.id } },
        create: { courierId: p.userId, areaId: a.id, isPrimary: a.primary },
        update: { isPrimary: a.primary },
      });
    }
  }
}

// ───────────────────────────── Warung & menu ─────────────────────────────

/**
 * Kategori menu GLOBAL bawaan (sama dengan migrasi global_categories). Hanya dibuat bila nama belum
 * ada (tanpa membedakan huruf besar/kecil) — perubahan admin (nama/urutan/nonaktif) tidak ditimpa.
 */
const MENU_CATEGORIES = [
  { id: 'c0mnucat0makananutama0001', name: 'Makanan utama' },
  { id: 'c0mnucat0nasi000000000002', name: 'Nasi' },
  { id: 'c0mnucat0miebakso00000003', name: 'Mie & bakso' },
  { id: 'c0mnucat0camilan000000004', name: 'Camilan' },
  { id: 'c0mnucat0minuman000000005', name: 'Minuman' },
  { id: 'c0mnucat0pakethemat000006', name: 'Paket hemat' },
  { id: 'c0mnucat0lainnya000000007', name: 'Lainnya' },
] as const;

type MenuCategoryName = (typeof MENU_CATEGORIES)[number]['name'];

/**
 * Pastikan kategori bawaan ada; kembalikan peta nama bawaan → id. Baris yang sudah ada dipakai apa
 * adanya: dicari menurut id tetap dulu (admin bisa mengganti nama kategori bawaan, mis. "Makanan
 * utama" → "Makanan Berat"; id-nya tetap), lalu menurut nama.
 */
async function seedMenuCategories(prisma: PrismaClient): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const c of MENU_CATEGORIES) {
    const existing =
      (await prisma.menuCategory.findUnique({ where: { id: c.id }, select: { id: true } })) ??
      (await prisma.menuCategory.findFirst({
        where: { name: { equals: c.name, mode: 'insensitive' } },
        select: { id: true },
      }));
    if (existing) {
      ids.set(c.name, existing.id);
      continue;
    }
    const last = await prisma.menuCategory.aggregate({ _max: { sortOrder: true } });
    const created = await prisma.menuCategory.create({
      data: { id: c.id, name: c.name, sortOrder: (last._max.sortOrder ?? 0) + 1 },
      select: { id: true },
    });
    ids.set(c.name, created.id);
  }
  return ids;
}

interface SeedShop {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  phone: string;
  address: string;
  at: Point;
  categories: string[];
  open: number;
  close: number;
  menu: {
    category: MenuCategoryName;
    items: { key: string; name: string; price: number; rec?: boolean }[];
  }[];
}

const SHOPS: SeedShop[] = [
  {
    id: ID.bakmiShop,
    ownerId: ID.bakmiOwner,
    name: 'Bakmi Jaya',
    description: 'Bakmi ayam rumahan sejak 1998.',
    phone: '+6281200000011',
    address: 'Jl. Dipatiukur No. 30, Coblong, Bandung',
    at: PLACE.bakmiJaya,
    categories: [CATEGORY.mieBakso],
    open: 7 * 60,
    close: 23 * 60,
    menu: [
      {
        category: 'Mie & bakso',
        items: [
          { key: 'bakmipangsit', name: 'Bakmi ayam pangsit', price: 22_000, rec: true },
          { key: 'bakmibakso', name: 'Bakmi ayam bakso', price: 24_000 },
        ],
      },
      {
        category: 'Camilan',
        items: [{ key: 'pangsitgoreng', name: 'Pangsit goreng (5 pcs)', price: 15_000 }],
      },
      {
        category: 'Minuman',
        items: [
          { key: 'esteh', name: 'Es teh manis', price: 6_000 },
          { key: 'esjeruk', name: 'Es jeruk', price: 8_000 },
        ],
      },
    ],
  },
  {
    id: ID.kopiShop,
    ownerId: ID.kopiOwner,
    name: 'Kopi Senja',
    description: 'Kopi susu gula aren & roti bakar.',
    phone: '+6281200000012',
    address: 'Jl. Ir. H. Juanda No. 88, Coblong, Bandung',
    at: PLACE.kopiSenja,
    categories: [CATEGORY.kopiMinuman, CATEGORY.rotiKue],
    open: 8 * 60,
    close: 23 * 60,
    menu: [
      {
        category: 'Minuman',
        items: [{ key: 'kopiaren', name: 'Es kopi susu aren', price: 16_000, rec: true }],
      },
      {
        category: 'Camilan',
        items: [{ key: 'rotibakar', name: 'Roti bakar cokelat', price: 16_000 }],
      },
    ],
  },
  {
    id: ID.busriShop,
    ownerId: ID.busriOwner,
    name: 'Warung Bu Sri',
    description: 'Masakan Sunda rumahan.',
    phone: '+6281200000013',
    address: 'Jl. Sukajadi No. 120, Sukajadi, Bandung',
    at: PLACE.buSri,
    categories: [CATEGORY.makananBerat],
    open: 6 * 60,
    close: 21 * 60,
    menu: [
      {
        category: 'Nasi',
        items: [
          { key: 'nasiayam', name: 'Nasi ayam goreng sambal', price: 20_000, rec: true },
          { key: 'nasitimbel', name: 'Nasi timbel komplit', price: 25_000 },
        ],
      },
      {
        category: 'Minuman',
        items: [{ key: 'tehtawar', name: 'Teh tawar hangat', price: 3_000 }],
      },
    ],
  },
];

const menuId = (key: string) => sid(`m${key}`);

async function seedShops(prisma: PrismaClient): Promise<void> {
  const menuCategoryIds = await seedMenuCategories(prisma);
  for (const s of SHOPS) {
    // Kolom geography tidak bisa ditulis lewat Prisma Client → raw SQL.
    await prisma.$executeRaw`
      INSERT INTO shops (id, owner_id, name, description, phone, address, location, is_active, op_status, updated_at)
      VALUES (${s.id}, ${s.ownerId}, ${s.name}, ${s.description}, ${s.phone}, ${s.address},
              ST_SetSRID(ST_MakePoint(${s.at.lng}, ${s.at.lat}), 4326)::geography, true, 'OPEN', now())
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name, description = EXCLUDED.description, phone = EXCLUDED.phone,
        address = EXCLUDED.address, location = EXCLUDED.location, is_active = true, updated_at = now()`;

    for (const categoryId of s.categories) {
      await prisma.shopCategoryOnShop.upsert({
        where: { shopId_categoryId: { shopId: s.id, categoryId } },
        create: { shopId: s.id, categoryId },
        update: {},
      });
    }
    for (let day = 1; day <= 7; day++) {
      await prisma.shopHours.upsert({
        where: { shopId_dayOfWeek: { shopId: s.id, dayOfWeek: day } },
        create: { shopId: s.id, dayOfWeek: day, openMinute: s.open, closeMinute: s.close },
        update: { openMinute: s.open, closeMinute: s.close },
      });
    }
    let sort = 0;
    for (const group of s.menu) {
      const categoryId = menuCategoryIds.get(group.category)!;
      for (const item of group.items) {
        const data = {
          name: item.name,
          price: item.price,
          isRecommended: !!item.rec,
          sortOrder: sort++,
          categoryId,
        };
        await prisma.menuItem.upsert({
          where: { id: menuId(item.key) },
          create: { id: menuId(item.key), shopId: s.id, ...data },
          update: { ...data, isAvailable: true, deletedAt: null },
        });
      }
    }
  }
}

// ───────────────────────────── Alamat ─────────────────────────────

const ADDRESSES = [
  {
    id: sid('addrkosmelati'),
    label: 'Kos Melati',
    address: 'Jl. Melati No. 12, Sukajadi, Bandung',
    detail: 'Kamar 7, lantai 2',
    note: 'Pagar hijau, sebelah warung fotokopi',
    at: PLACE.kosMelati,
    primary: true,
  },
  {
    id: sid('addrkampusitb'),
    label: 'Kampus ITB',
    address: 'Jl. Ganesha No. 10, Coblong, Bandung',
    detail: 'Gerbang depan',
    note: 'Tunggu di pos satpam',
    at: PLACE.kampusItb,
    primary: false,
  },
  {
    id: sid('addrrumahibu'),
    label: 'Rumah Ibu',
    address: 'Jl. Dipatiukur No. 5, Coblong, Bandung',
    detail: null,
    note: 'Rumah cat putih',
    at: PLACE.rumahIbu,
    primary: false,
  },
];

async function seedAddresses(prisma: PrismaClient): Promise<void> {
  for (const a of ADDRESSES) {
    await prisma.$executeRaw`
      INSERT INTO addresses (id, user_id, label, address, detail, note, receiver_name, receiver_phone, location, is_primary, updated_at)
      VALUES (${a.id}, ${ID.sinta}, ${a.label}, ${a.address}, ${a.detail}, ${a.note}, 'Sinta Rahma', '+6281200000001',
              ST_SetSRID(ST_MakePoint(${a.at.lng}, ${a.at.lat}), 4326)::geography, ${a.primary}, now())
      ON CONFLICT (id) DO UPDATE SET
        label = EXCLUDED.label, address = EXCLUDED.address, detail = EXCLUDED.detail, note = EXCLUDED.note,
        location = EXCLUDED.location, is_primary = EXCLUDED.is_primary, updated_at = now()`;
  }
}

// ───────────────────────────── Promo ─────────────────────────────

async function seedPromos(prisma: PrismaClient): Promise<void> {
  const period = {
    // Periode WIB: 00:00 tanggal mulai s/d 00:00 sehari setelah tanggal akhir.
    startsAt: new Date('2026-11-01T00:00:00+07:00'),
    endsAt: new Date('2028-01-01T00:00:00+07:00'),
    daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
  };
  await prisma.promo.upsert({
    where: { id: ID.bakmiPromo },
    create: {
      id: ID.bakmiPromo,
      shopId: ID.bakmiShop,
      type: 'PCT',
      status: 'ACTIVE',
      title: 'Diskon 10%',
      terms: 'Maks. Rp10.000, min. belanja Rp40.000',
      percent: 10,
      maxDiscount: 10_000,
      minSubtotal: 40_000,
      createdById: ID.bakmiOwner,
      ...period,
    },
    update: { status: 'ACTIVE', ...period },
  });
  await prisma.promo.upsert({
    where: { id: ID.ongkirPromo },
    create: {
      id: ID.ongkirPromo,
      shopId: null,
      type: 'DELIVERY_FEE',
      status: 'ACTIVE',
      title: 'Potongan ongkir Rp3.000',
      terms: 'Berlaku untuk semua warung',
      amount: 3_000,
      createdById: ID.admin,
      ...period,
    },
    update: { status: 'ACTIVE', ...period },
  });
}

// ───────────────────────────── Ledger ─────────────────────────────

type Line =
  | { system: keyof typeof SYSTEM; debit?: number; credit?: number }
  | { userId: string; type: 'USER_AVAILABLE' | 'USER_HELD'; debit?: number; credit?: number };

/**
 * Versi ringkas LedgerService.post untuk seed (tanpa Nest DI): idempoten per key, akun pengguna
 * dibuat bila belum ada (saldo awal 0), saldo diperbarui trigger DB.
 */
async function post(
  tx: Tx,
  e: {
    key: string;
    type: JournalType;
    description: string;
    ref: { type: string; id: string; code: string };
    createdById?: string;
    createdAt: Date;
    lines: Line[];
  },
): Promise<void> {
  if (await tx.journalEntry.findUnique({ where: { idempotencyKey: e.key } })) return;
  const debit = e.lines.reduce((s, l) => s + (l.debit ?? 0), 0);
  const credit = e.lines.reduce((s, l) => s + (l.credit ?? 0), 0);
  if (debit !== credit || debit <= 0) throw new Error(`Jurnal ${e.key} tidak seimbang`);

  const lines: { accountId: string; debit: number; credit: number }[] = [];
  for (const l of e.lines) {
    if ((l.debit ?? 0) + (l.credit ?? 0) === 0) continue;
    let accountId: string;
    if ('system' in l) {
      accountId = SYSTEM[l.system];
    } else {
      await tx.$executeRaw`
        INSERT INTO ledger_accounts (id, type, user_id, balance)
        VALUES (${sid(`acc${l.type === 'USER_HELD' ? 'h' : 'a'}${l.userId.slice(5, 19)}`)},
                ${l.type}::"LedgerAccountType", ${l.userId}, 0)
        ON CONFLICT (user_id, type) DO NOTHING`;
      const acc = await tx.ledgerAccount.findUniqueOrThrow({
        where: { userId_type: { userId: l.userId, type: l.type } },
        select: { id: true },
      });
      accountId = acc.id;
    }
    lines.push({ accountId, debit: l.debit ?? 0, credit: l.credit ?? 0 });
  }
  await tx.journalEntry.create({
    data: {
      type: e.type,
      idempotencyKey: e.key,
      description: e.description,
      referenceType: e.ref.type,
      referenceId: e.ref.id,
      referenceCode: e.ref.code,
      createdById: e.createdById,
      createdAt: e.createdAt,
      lines: { create: lines.map((l) => ({ ...l, createdAt: e.createdAt })) },
    },
  });
}

// ───────────────────────────── Top up ─────────────────────────────

/**
 * Saldo Sinta: total top up 299.000 − ANT-2375 (53.000, selesai) − dana ditahan ANT-2381 (53.000),
 * ANT-2392 (49.000) & ANT-2402 (19.000) = Rp125.000 tersedia (sesuai desain) — sampai ANT-2392
 * batal otomatis (lihat di bawah).
 */
const TOPUPS = [
  { key: 'tu1', amount: 250_000, uniqueCode: 412, daysAgo: 7 },
  { key: 'tu2', amount: 48_000, uniqueCode: 588, daysAgo: 2 },
];

async function seedTopups(prisma: PrismaClient, now: Date): Promise<void> {
  for (const t of TOPUPS) {
    const id = sid(`topup${t.key}`);
    if (await prisma.topupRequest.findUnique({ where: { id } })) continue;
    const createdAt = minutesAgo(now, t.daysAgo * 24 * 60);
    const reviewedAt = new Date(createdAt.getTime() + 20 * 60_000);
    const total = t.amount + t.uniqueCode;
    await prisma.$transaction(async (tx) => {
      const [{ n }] = await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('topup_code_seq') AS n`;
      const yymm = createdAt.toISOString().slice(2, 7).replace('-', '');
      const code = `TU-${yymm}${String(n).padStart(4, '0')}`;
      await tx.topupRequest.create({
        data: {
          id,
          code,
          userId: ID.sinta,
          amount: t.amount,
          uniqueCode: t.uniqueCode,
          totalAmount: total,
          status: 'APPROVED',
          expiresAt: new Date(createdAt.getTime() + 24 * 3600_000),
          senderName: 'SINTA RAHMA',
          senderBank: 'BCA',
          proofSubmittedAt: new Date(createdAt.getTime() + 5 * 60_000),
          reviewedById: ID.admin,
          reviewedAt,
          createdAt,
        },
      });
      await post(tx, {
        key: `topup:approve:${id}`,
        type: 'TOPUP_APPROVED',
        description: 'Top up disetujui admin',
        ref: { type: 'topup', id, code },
        createdById: ID.admin,
        createdAt: reviewedAt,
        lines: [
          { system: 'ADMIN_BANK', debit: total },
          { userId: ID.sinta, type: 'USER_AVAILABLE', credit: total },
        ],
      });
    });
  }
}

// ───────────────────────────── Pesanan makanan ─────────────────────────────

interface SeedOrder {
  code: string;
  shopId: string;
  shopName: string;
  merchantId: string;
  status: OrderStatus;
  courierId?: string;
  deliverTo: (typeof ADDRESSES)[number];
  items: { key: string; name: string; price: number; qty: number; note?: string }[];
  promo?: { id: string; title: string; kind: 'ITEM' | 'DELIVERY'; discount: number };
  distanceMeters: number;
  travelMinutes: number;
  shopNote?: string;
  /** Menit sebelum `now` untuk setiap langkah status yang sudah terjadi. */
  steps: Partial<Record<OrderStatus, number>>;
  prepMinutes?: number;
  review?: { shop: number; courier: number; comment: string; tags: string[] };
}

const FOOD_FEE = { baseFee: 5_000, baseKm: 1, perKm: 1_000 };
const FEES = { merchantCommissionPct: 10, courierCutPct: 10 };

function foodFee(distanceMeters: number): number {
  const extra = Math.max(0, distanceMeters - FOOD_FEE.baseKm * 1000);
  return FOOD_FEE.baseFee + FOOD_FEE.perKm * Math.ceil(extra / 1000);
}

const ORDERS: SeedOrder[] = [
  {
    // Riwayat: sudah selesai kemarin (mengisi saldo warung & kurir, rating).
    code: 'ANT-2375',
    shopId: ID.kopiShop,
    shopName: 'Kopi Senja',
    merchantId: ID.kopiOwner,
    status: 'DELIVERED',
    courierId: ID.andi,
    deliverTo: ADDRESSES[1],
    items: [
      { key: 'kopiaren', name: 'Es kopi susu aren', price: 16_000, qty: 2 },
      { key: 'rotibakar', name: 'Roti bakar cokelat', price: 16_000, qty: 1 },
    ],
    distanceMeters: 850,
    travelMinutes: 4,
    steps: {
      PENDING_MERCHANT: 26 * 60,
      ACCEPTED: 26 * 60 - 1,
      COOKING: 26 * 60 - 2,
      READY: 26 * 60 - 12,
      PICKED_UP: 26 * 60 - 16,
      DELIVERED: 26 * 60 - 22,
    },
    prepMinutes: 10,
    review: { shop: 5, courier: 5, comment: 'Kopinya enak, masih dingin.', tags: ['Enak'] },
  },
  {
    // Desain: sedang diantar Andi P.
    code: 'ANT-2381',
    shopId: ID.bakmiShop,
    shopName: 'Bakmi Jaya',
    merchantId: ID.bakmiOwner,
    status: 'PICKED_UP',
    courierId: ID.andi,
    deliverTo: ADDRESSES[0],
    items: [
      { key: 'bakmipangsit', name: 'Bakmi ayam pangsit', price: 22_000, qty: 2, note: 'Pedas' },
      { key: 'esteh', name: 'Es teh manis', price: 6_000, qty: 1 },
    ],
    promo: { id: ID.bakmiPromo, title: 'Diskon 10%', kind: 'ITEM', discount: 5_000 },
    distanceMeters: 3_300,
    travelMinutes: 11,
    shopNote: 'Sambal dipisah ya',
    steps: {
      PENDING_MERCHANT: 25,
      ACCEPTED: 24,
      COOKING: 23,
      READY: 12,
      PICKED_UP: 8,
    },
    prepMinutes: 12,
  },
  {
    // Desain 'Menunggu warung menerima'. Sesuai aturan bisnis, 5 menit tanpa respons warung →
    // sweeper membatalkan otomatis + refund (desain 'Pesanan dibatalkan otomatis'), saldo Sinta jadi 174.000.
    code: 'ANT-2392',
    shopId: ID.bakmiShop,
    shopName: 'Bakmi Jaya',
    merchantId: ID.bakmiOwner,
    status: 'PENDING_MERCHANT',
    deliverTo: ADDRESSES[1],
    items: [
      { key: 'bakmibakso', name: 'Bakmi ayam bakso', price: 24_000, qty: 1 },
      { key: 'pangsitgoreng', name: 'Pangsit goreng (5 pcs)', price: 15_000, qty: 1 },
      { key: 'esjeruk', name: 'Es jeruk', price: 8_000, qty: 1 },
    ],
    promo: {
      id: ID.ongkirPromo,
      title: 'Potongan ongkir Rp3.000',
      kind: 'DELIVERY',
      discount: 3_000,
    },
    distanceMeters: 700,
    travelMinutes: 3,
    steps: { PENDING_MERCHANT: 1 },
  },
];

const ORDER_FLOW: OrderStatus[] = [
  'PENDING_MERCHANT',
  'ACCEPTED',
  'COOKING',
  'READY',
  'PICKED_UP',
  'DELIVERED',
];

async function seedOrders(prisma: PrismaClient, now: Date): Promise<void> {
  for (const o of ORDERS) {
    const id = sid(`order${o.code}`);
    if (await prisma.order.findUnique({ where: { code: o.code } })) continue;

    const at = (s: OrderStatus) => (o.steps[s] === undefined ? null : minutesAgo(now, o.steps[s]));
    const createdAt = at('PENDING_MERCHANT')!;
    const subtotal = o.items.reduce((s, i) => s + i.price * i.qty, 0);
    const deliveryFee = foodFee(o.distanceMeters);
    const itemDiscount = o.promo?.kind === 'ITEM' ? o.promo.discount : 0;
    const deliveryDiscount = o.promo?.kind === 'DELIVERY' ? o.promo.discount : 0;
    const split = splitOrder({
      subtotal,
      itemDiscount,
      deliveryFee,
      deliveryDiscount,
      commissionPct: FEES.merchantCommissionPct,
      courierCutPct: FEES.courierCutPct,
    });
    const reached = ORDER_FLOW.slice(0, ORDER_FLOW.indexOf(o.status) + 1);

    await prisma.$transaction(async (tx) => {
      await tx.order.create({
        data: {
          id,
          code: o.code,
          customerId: ID.sinta,
          shopId: o.shopId,
          courierId: o.courierId,
          areaId: AREA.coblong,
          status: o.status,
          shopName: o.shopName,
          deliveryLabel: o.deliverTo.label,
          deliveryAddress: o.deliverTo.address,
          deliveryDetail: o.deliverTo.detail,
          receiverName: 'Sinta Rahma',
          receiverPhone: '+6281200000001',
          deliveryLat: o.deliverTo.at.lat,
          deliveryLng: o.deliverTo.at.lng,
          courierNote: o.deliverTo.note,
          shopNote: o.shopNote,
          originalSubtotal: subtotal,
          subtotal,
          itemDiscount,
          deliveryFee,
          deliveryDiscount,
          total: split.total,
          promoId: o.promo?.id,
          promoTitle: o.promo?.title,
          distanceMeters: o.distanceMeters,
          travelMinutes: o.travelMinutes,
          commissionPct: FEES.merchantCommissionPct,
          courierCutPct: FEES.courierCutPct,
          merchantEarning: split.merchantEarning,
          courierEarning: split.courierEarning,
          platformEarning: split.platformEarning,
          prepMinutes: o.prepMinutes,
          merchantDeadline: new Date(createdAt.getTime() + 5 * 60_000),
          acceptedAt: at('ACCEPTED'),
          cookingAt: at('COOKING'),
          readyAt: at('READY'),
          courierAssignedAt: o.courierId ? new Date(at('COOKING')!.getTime() + 3 * 60_000) : null,
          pickedUpAt: at('PICKED_UP'),
          deliveredAt: at('DELIVERED'),
          createdAt,
          items: {
            create: o.items.map((i) => ({
              menuItemId: menuId(i.key),
              name: i.name,
              qty: i.qty,
              unitPrice: i.price,
              effectiveUnitPrice: i.price,
              lineTotal: i.price * i.qty,
              note: i.note,
            })),
          },
          events: {
            create: reached.map((to, idx) => ({
              fromStatus: idx === 0 ? null : reached[idx - 1],
              toStatus: to,
              actorId:
                to === 'PENDING_MERCHANT'
                  ? ID.sinta
                  : to === 'PICKED_UP' || to === 'DELIVERED'
                    ? o.courierId
                    : o.merchantId,
              actorRole:
                to === 'PENDING_MERCHANT'
                  ? 'CUSTOMER'
                  : to === 'PICKED_UP' || to === 'DELIVERED'
                    ? 'COURIER'
                    : 'MERCHANT',
              createdAt: at(to)!,
            })),
          },
        },
      });

      if (o.promo) {
        await tx.promoRedemption.create({
          data: {
            promoId: o.promo.id,
            userId: ID.sinta,
            orderId: id,
            discount: o.promo.discount,
            createdAt,
          },
        });
        await tx.promo.update({
          where: { id: o.promo.id },
          data: { usedCount: { increment: 1 } },
        });
      }

      await post(tx, {
        key: `order:hold:${id}`,
        type: 'ORDER_HOLD',
        description: `Pesanan ${o.code} · ${o.shopName}`,
        ref: { type: 'order', id, code: o.code },
        createdById: ID.sinta,
        createdAt,
        lines: [
          { userId: ID.sinta, type: 'USER_AVAILABLE', debit: split.total },
          { userId: ID.sinta, type: 'USER_HELD', credit: split.total },
        ],
      });

      if (o.status === 'DELIVERED' && o.courierId) {
        await post(tx, {
          key: `order:settle:${id}`,
          type: 'ORDER_SETTLED',
          description: `Pesanan ${o.code} selesai`,
          ref: { type: 'order', id, code: o.code },
          createdAt: at('DELIVERED')!,
          lines: [
            { userId: ID.sinta, type: 'USER_HELD', debit: split.total },
            { userId: o.merchantId, type: 'USER_AVAILABLE', credit: split.merchantEarning },
            { userId: o.courierId, type: 'USER_AVAILABLE', credit: split.courierEarning },
            split.platformEarning >= 0
              ? { system: 'COMMISSION', credit: split.platformEarning }
              : { system: 'COMMISSION', debit: -split.platformEarning },
          ],
        });
      }

      if (o.review && o.courierId) {
        const reviewAt = new Date(at('DELIVERED')!.getTime() + 30 * 60_000);
        await tx.shopReview.create({
          data: {
            orderId: id,
            shopId: o.shopId,
            customerId: ID.sinta,
            rating: o.review.shop,
            tags: o.review.tags,
            comment: o.review.comment,
            createdAt: reviewAt,
          },
        });
        await tx.shop.update({
          where: { id: o.shopId },
          data: { ratingSum: { increment: o.review.shop }, ratingCount: { increment: 1 } },
        });
        await tx.courierRating.create({
          data: {
            jobType: 'FOOD',
            jobId: id,
            courierId: o.courierId,
            customerId: ID.sinta,
            rating: o.review.courier,
            tags: ['Ramah'],
            createdAt: reviewAt,
          },
        });
        await tx.partnerApplication.update({
          where: { userId: o.courierId },
          data: { ratingSum: { increment: o.review.courier }, ratingCount: { increment: 1 } },
        });
      }
    });
  }
}

// ───────────────────────────── Kirim barang ─────────────────────────────

async function seedParcel(prisma: PrismaClient, now: Date): Promise<void> {
  const code = 'ANT-2402';
  const id = sid('parcelant2402');
  if (await prisma.parcel.findUnique({ where: { code } })) return;

  const keyB64 = process.env.ENCRYPTION_KEY;
  if (!keyB64) throw new Error('ENCRYPTION_KEY wajib ada di .env (PIN kiriman dienkripsi).');
  const key = Buffer.from(keyB64, 'base64');
  if (key.length !== 32) throw new Error('ENCRYPTION_KEY harus base64 dari 32 byte.');

  // Sedang, 4 kg: tarif dasar 18.000 + 1 kg di atas 3 kg × 1.000.
  const baseFee = 18_000;
  const weightFee = 1_000;
  const total = baseFee + weightFee;
  const courierEarning = total - Math.round((total * FEES.courierCutPct) / 100);
  const createdAt = minutesAgo(now, 30);
  const status: ParcelStatus = 'IN_TRANSIT';
  const steps: [ParcelStatus | null, ParcelStatus, number, string | null][] = [
    [null, 'SEARCHING_COURIER', 30, ID.sinta],
    ['SEARCHING_COURIER', 'ASSIGNED', 27, ID.andi],
    ['ASSIGNED', 'PICKED_UP', 18, ID.andi],
    ['PICKED_UP', 'IN_TRANSIT', 17, ID.andi],
  ];

  await prisma.$transaction(async (tx) => {
    await tx.parcel.create({
      data: {
        id,
        code,
        senderId: ID.sinta,
        courierId: ID.andi,
        areaId: AREA.coblong,
        status,
        pickupAddress: 'Jl. Dipatiukur No. 5, Coblong, Bandung',
        pickupLat: PLACE.rumahIbu.lat,
        pickupLng: PLACE.rumahIbu.lng,
        senderName: 'Sinta Rahma',
        senderPhone: '+6281200000001',
        dropAddress: 'Jl. Melati No. 12, Sukajadi, Bandung',
        dropDetail: 'Kamar 7, lantai 2',
        dropLat: PLACE.kosMelati.lat,
        dropLng: PLACE.kosMelati.lng,
        receiverName: 'Dewi Lestari',
        receiverPhone: '+6281200000031',
        courierNote: 'Rumah cat putih, titip ke Ibu',
        size: 'MEDIUM',
        weightGrams: 4_000,
        goodsType: 'CLOTHING',
        goodsNote: 'Baju & selimut',
        prohibitedConsentAt: createdAt,
        baseFee,
        weightFee,
        total,
        distanceMeters: 3_500,
        travelMinutes: 12,
        courierCutPct: FEES.courierCutPct,
        courierEarning,
        platformEarning: total - courierEarning,
        pinEnc: encryptAesGcm(key, randomNumericCode(4)),
        searchDeadline: new Date(createdAt.getTime() + 15 * 60_000),
        assignedAt: minutesAgo(now, 27),
        arrivedAtPickupAt: minutesAgo(now, 21),
        pickedUpAt: minutesAgo(now, 18),
        inTransitAt: minutesAgo(now, 17),
        createdAt,
        events: {
          create: steps.map(([from, to, m, actor]) => ({
            fromStatus: from,
            toStatus: to,
            actorId: actor,
            actorRole: actor === ID.sinta ? 'CUSTOMER' : 'COURIER',
            createdAt: minutesAgo(now, m),
          })),
        },
      },
    });
    await post(tx, {
      key: `parcel:hold:${id}`,
      type: 'PARCEL_HOLD',
      description: `Kirim barang ${code}`,
      ref: { type: 'parcel', id, code },
      createdById: ID.sinta,
      createdAt,
      lines: [
        { userId: ID.sinta, type: 'USER_AVAILABLE', debit: total },
        { userId: ID.sinta, type: 'USER_HELD', credit: total },
      ],
    });
  });
}

// ───────────────────────────── Main ─────────────────────────────

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Seed demo tidak boleh dijalankan di production.');
  }
  const password = demoPassword();
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!url) throw new Error('DIRECT_URL / DATABASE_URL belum diisi (.env).');

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: url }),
    transactionOptions: { maxWait: 10_000, timeout: 30_000 },
  });
  const now = new Date();
  try {
    await seedUsers(prisma, now, password);
    await seedPartners(prisma, now);
    await seedShops(prisma);
    await seedAddresses(prisma);
    await seedPromos(prisma);
    await seedTopups(prisma, now);
    await seedOrders(prisma, now);
    await seedParcel(prisma, now);
    // Kode ANT-#### dari aplikasi tidak boleh bertabrakan dengan kode seed.
    await prisma.$queryRaw`
      SELECT setval('order_code_seq', GREATEST((SELECT last_value FROM order_code_seq), 2500))`;

    const sinta = await prisma.ledgerAccount.findMany({
      where: { userId: ID.sinta },
      select: { type: true, balance: true },
    });
    const bal = Object.fromEntries(sinta.map((a) => [a.type, a.balance]));
    console.log(
      `Seed selesai: ${USERS.length} akun demo, ${SHOPS.length} warung, pesanan ${ORDERS.map((o) => o.code).join(', ')}, kiriman ANT-2402.`,
    );
    console.log(
      `Saldo Sinta: tersedia Rp${(bal.USER_AVAILABLE ?? 0).toLocaleString('id-ID')}, ditahan Rp${(bal.USER_HELD ?? 0).toLocaleString('id-ID')}.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
