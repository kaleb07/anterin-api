import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { MailService } from '@/infrastructure/mail/mail.service';
import { NotificationsService } from '@/modules/notifications/notifications.service';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type {
  ApplicationItem,
  PartnerApplication,
  Prisma,
  UploadedAsset,
} from '@/infrastructure/prisma/generated/client';
import type { ApplicationItemKind } from '@/infrastructure/prisma/generated/enums';
import type { OtpSentResponse } from '@/modules/auth/dto/auth.response';
import { AuthService } from '@/modules/auth/auth.service';
import type { CreateBankAccountDto } from '@/modules/bank-accounts/bank-accounts.dto';
import { BankAccountsService } from '@/modules/bank-accounts/bank-accounts.service';
import type { WorkAreasDto } from '@/modules/couriers/work-areas.dto';
import { WorkAreasService } from '@/modules/couriers/work-areas.service';
import type { UpdateShopProfileDto, UpsertShopDto } from '@/modules/shops/dto/shop.dto';
import { ShopsService } from '@/modules/shops/shops.service';
import { UploadsService } from '@/modules/uploads/uploads.service';
import { UsersService } from '@/modules/users/users.service';
import type {
  PartnerApplicationResponse,
  StartPartnerRegistrationDto,
  VehicleDto,
} from './dto/partner.dto';
import { DOCUMENT_KINDS, ITEM_LABELS, PARTNER_KINDS, allowedKinds } from './partner-items';

type AppWithItems = PartnerApplication & {
  items: (ApplicationItem & { asset: UploadedAsset | null })[];
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Akun mitra yang belum verifikasi email (tidak pernah memasukkan OTP) dihapus setelah ini. */
export const UNVERIFIED_DRAFT_TTL_MS = DAY_MS;

/**
 * Pengingat "lengkapi pendaftaran" untuk akun terverifikasi yang masih DRAFT: hari ke-2 sejak
 * daftar, lalu sekali lagi 5 hari kemudian (≈ hari ke-7). Tidak pernah dihapus otomatis.
 */
export const DRAFT_REMINDERS = { firstAfterMs: 2 * DAY_MS, secondAfterMs: 5 * DAY_MS, max: 2 };

/**
 * Pendaftaran mitra (09/10) & status (M14/M15/K10/K11).
 * Alur: daftar = akun saja (OTP → verifikasi → masuk), lalu "Lengkapi data" setelah masuk dan
 * "Kirim untuk ditinjau" (DRAFT → REVIEW). Fitur operasional terkunci sampai ACTIVE
 * (`PartnerActiveGuard`).
 * Aturan edit: DRAFT → semua item; NEEDS_FIX → hanya item yang ditandai admin (lalu kembali
 * PENDING); REVIEW/ACTIVE → terkunci.
 */
@Injectable()
export class PartnerApplicationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly auth: AuthService,
    private readonly shops: ShopsService,
    private readonly bankAccounts: BankAccountsService,
    private readonly workAreas: WorkAreasService,
    private readonly uploads: UploadsService,
    private readonly mail: MailService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Daftar mitra = akun saja: User UNVERIFIED + PartnerApplication DRAFT, lalu OTP langsung
   * dikirim. Verifikasi lewat POST /auth/otp/verify → akun aktif & langsung masuk (sama seperti
   * pelanggan); data warung/kendaraan/dokumen/rekening dilengkapi setelah masuk.
   */
  register(dto: StartPartnerRegistrationDto): Promise<OtpSentResponse> {
    return this.auth.register(dto, {
      role: dto.type,
      onCreated: (user, tx) =>
        tx.partnerApplication.create({ data: { userId: user.id, type: dto.type } }),
    });
  }

  async get(userId: string): Promise<PartnerApplicationResponse> {
    return this.toResponse(await this.load(userId), { includeDocumentUrls: true });
  }

  /** Lengkapi data merchant – data warung (SHOP_DATA + SHOP_LOCATION). */
  async saveShop(userId: string, dto: UpsertShopDto): Promise<PartnerApplicationResponse> {
    const app = await this.load(userId);
    this.assertType(app, 'MERCHANT');
    this.assertEditable(app, ['SHOP_DATA', 'SHOP_LOCATION']);
    await this.shops.upsertFromRegistration(userId, dto);
    await this.markProvided(app, ['SHOP_DATA', 'SHOP_LOCATION']);
    return this.get(userId);
  }

  /** Lengkapi data kurir – kendaraan. */
  async saveVehicle(userId: string, dto: VehicleDto): Promise<PartnerApplicationResponse> {
    const app = await this.load(userId);
    this.assertType(app, 'COURIER');
    this.assertEditable(app, ['VEHICLE_DATA']);
    await this.prisma.partnerApplication.update({
      where: { id: app.id },
      data: {
        vehicleType: dto.vehicleType,
        vehicleBrand: dto.brand,
        vehicleYear: dto.year,
        vehiclePlate: dto.plate,
        vehicleColor: dto.color,
      },
    });
    await this.markProvided(app, ['VEHICLE_DATA']);
    return this.get(userId);
  }

  /**
   * Lengkapi data kurir (10b) – wilayah kerja. Bukan item yang dinilai admin; setelah disetujui
   * diganti lewat PUT /courier/work-areas kapan saja.
   */
  async saveWorkAreas(userId: string, dto: WorkAreasDto): Promise<PartnerApplicationResponse> {
    const app = await this.load(userId);
    this.assertType(app, 'COURIER');
    await this.workAreas.set(userId, dto);
    return this.get(userId);
  }

  /** Lengkapi data – dokumen (publicId hasil unggah purpose PARTNER_DOCUMENT). */
  async saveDocument(
    userId: string,
    kind: ApplicationItemKind,
    publicId: string,
  ): Promise<PartnerApplicationResponse> {
    const app = await this.load(userId);
    if (!DOCUMENT_KINDS.has(kind) || !allowedKinds(app.type).includes(kind)) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [
          {
            field: 'kind',
            messages: ['Dokumen ini tidak diperlukan untuk jenis pendaftaran ini.'],
          },
        ],
      );
    }
    this.assertEditable(app, [kind]);
    const { asset, resource } = await this.uploads.verify(userId, 'PARTNER_DOCUMENT', publicId);
    await this.prisma.$transaction(async (tx) => {
      const old = app.items.find((i) => i.kind === kind);
      await this.uploads.markAttached(asset, resource, tx);
      await tx.applicationItem.upsert({
        where: { applicationId_kind: { applicationId: app.id, kind } },
        create: { applicationId: app.id, kind, assetId: asset.id },
        update: { assetId: asset.id, status: 'PENDING', reason: null, reviewedAt: null },
      });
      if (old?.assetId) await this.uploads.release(old.assetId, tx);
    });
    return this.get(userId);
  }

  // ───────────── Perubahan oleh admin (detail verifikasi mitra) ─────────────

  /** Signature unggah dokumen atas nama pendaftar (aset milik pendaftar, laju per admin). */
  async documentSignatureForAdmin(userId: string, adminId: string, kind: ApplicationItemKind) {
    const app = await this.load(userId);
    this.assertDocumentKind(app, kind);
    return this.uploads.createSignatureOnBehalf(userId, adminId, 'PARTNER_DOCUMENT');
  }

  /**
   * Admin mengganti dokumen pendaftar. Tanpa cek tahap pendaftaran; item langsung "Sesuai"
   * (admin yang mengunggahnya). Mengembalikan item sebelumnya untuk audit.
   */
  async replaceDocumentByAdmin(
    userId: string,
    kind: ApplicationItemKind,
    publicId: string,
  ): Promise<{ hadDocument: boolean; previousStatus: string | null }> {
    const app = await this.load(userId);
    this.assertDocumentKind(app, kind);
    const { asset, resource } = await this.uploads.verify(userId, 'PARTNER_DOCUMENT', publicId);
    const old = app.items.find((i) => i.kind === kind);
    await this.prisma.$transaction(async (tx) => {
      await this.uploads.markAttached(asset, resource, tx);
      await tx.applicationItem.upsert({
        where: { applicationId_kind: { applicationId: app.id, kind } },
        create: {
          applicationId: app.id,
          kind,
          assetId: asset.id,
          status: 'ACCEPTED',
          reviewedAt: new Date(),
        },
        update: { assetId: asset.id, status: 'ACCEPTED', reason: null, reviewedAt: new Date() },
      });
      if (old?.assetId) await this.uploads.release(old.assetId, tx);
    });
    return { hadDocument: !!old?.assetId, previousStatus: old?.status ?? null };
  }

  /** Admin mengubah data kendaraan kurir; item VEHICLE_DATA → "Sesuai". */
  async updateVehicleByAdmin(userId: string, dto: VehicleDto) {
    const app = await this.load(userId);
    this.assertType(app, 'COURIER');
    const before = {
      vehicleType: app.vehicleType,
      brand: app.vehicleBrand,
      year: app.vehicleYear,
      plate: app.vehiclePlate,
      color: app.vehicleColor,
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.partnerApplication.update({
        where: { id: app.id },
        data: {
          vehicleType: dto.vehicleType,
          vehicleBrand: dto.brand,
          vehicleYear: dto.year,
          vehiclePlate: dto.plate,
          vehicleColor: dto.color,
        },
      });
      await this.acceptItem(app.id, 'VEHICLE_DATA', tx);
    });
    return { before };
  }

  /** Admin mengubah data warung (nama, kontak, deskripsi, kategori); item SHOP_DATA → "Sesuai". */
  async updateShopDataByAdmin(userId: string, dto: UpdateShopProfileDto) {
    const app = await this.load(userId);
    this.assertType(app, 'MERCHANT');
    const before = await this.shops.summaryForOwner(userId);
    if (!before) {
      throw new AppException(
        ErrorCode.REVIEW_INVALID,
        'Pendaftar belum mengisi data warung.',
        HttpStatus.CONFLICT,
      );
    }
    await this.shops.updateProfile(userId, dto);
    await this.acceptItem(app.id, 'SHOP_DATA');
    return {
      before: {
        name: before.name,
        phone: before.phone,
        description: before.description,
        categorySlugs: before.categories.map((c) => c.slug),
      },
    };
  }

  /** Item ditandai "Sesuai" oleh admin (dibuat bila belum ada). */
  private async acceptItem(
    applicationId: string,
    kind: ApplicationItemKind,
    tx: Prisma.TransactionClient = this.prisma,
  ) {
    const now = new Date();
    await tx.applicationItem.upsert({
      where: { applicationId_kind: { applicationId, kind } },
      create: { applicationId, kind, status: 'ACCEPTED', reviewedAt: now },
      update: { status: 'ACCEPTED', reason: null, reviewedAt: now },
    });
  }

  private assertDocumentKind(app: AppWithItems, kind: ApplicationItemKind): void {
    if (DOCUMENT_KINDS.has(kind) && allowedKinds(app.type).includes(kind)) return;
    throw new AppException(
      ErrorCode.VALIDATION_ERROR,
      'Data yang dikirim tidak valid.',
      HttpStatus.BAD_REQUEST,
      [{ field: 'kind', messages: ['Dokumen ini tidak diperlukan untuk jenis pendaftaran ini.'] }],
    );
  }

  /** Lengkapi data – rekening pencairan (satu rekening utama; nama pemilik = nama akun). */
  async saveBankAccount(
    userId: string,
    dto: CreateBankAccountDto,
  ): Promise<PartnerApplicationResponse> {
    const app = await this.load(userId);
    this.assertEditable(app, ['BANK_ACCOUNT']);
    const existing = await this.bankAccounts.list(userId);
    for (const acc of existing) await this.bankAccounts.remove(userId, acc.id);
    await this.bankAccounts.create(userId, dto);
    await this.markProvided(app, ['BANK_ACCOUNT']);
    return this.get(userId);
  }

  /** "Kirim untuk ditinjau": cek kelengkapan → REVIEW (tanpa OTP; email sudah terverifikasi). */
  async submit(userId: string): Promise<PartnerApplicationResponse> {
    const app = await this.load(userId);
    if (app.status !== 'DRAFT') throw this.notEditable();
    await this.assertComplete(app);
    // Bersyarat status agar dua klik bersamaan tidak sama-sama lolos.
    const updated = await this.prisma.partnerApplication.updateMany({
      where: { id: app.id, status: 'DRAFT' },
      data: { status: 'REVIEW', submittedAt: new Date() },
    });
    if (updated.count !== 1) throw this.notEditable();
    await this.notifyAdminsSubmitted(app, false);
    return this.get(userId);
  }

  /** M15/K11 "Kirim ulang untuk ditinjau": semua item yang ditandai harus sudah diperbaiki. */
  async resubmit(userId: string): Promise<PartnerApplicationResponse> {
    const app = await this.load(userId);
    if (app.status !== 'NEEDS_FIX') throw this.notEditable();
    const pendingFix = app.items.filter((i) => i.status === 'NEEDS_FIX').map((i) => i.kind);
    if (pendingFix.length) {
      throw new AppException(
        ErrorCode.APPLICATION_INCOMPLETE,
        'Masih ada data yang perlu diperbaiki.',
        HttpStatus.BAD_REQUEST,
        { missing: pendingFix },
      );
    }
    await this.assertComplete(app);
    await this.prisma.partnerApplication.update({
      where: { id: app.id },
      data: { status: 'REVIEW' },
    });
    await this.notifyAdminsSubmitted(app, true);
    return this.get(userId);
  }

  /**
   * Admin: ada pendaftaran (baru/kiriman ulang) di antrean verifikasi. Best-effort seperti
   * `notifyAdmins`: status sudah REVIEW, jadi gagal mengambil nama tidak boleh membuat 500 —
   * notifikasi tetap dikirim tanpa nama.
   */
  private async notifyAdminsSubmitted(app: AppWithItems, resubmit: boolean): Promise<void> {
    const user = await this.users.findById(app.userId).catch(() => null);
    const who = [app.type === 'MERCHANT' ? 'Merchant' : 'Kurir', user?.name].filter(Boolean);
    await this.notifications.notifyAdmins({
      category: 'SYSTEM',
      type: 'admin.verification_submitted',
      title: resubmit ? 'Pendaftaran dikirim ulang' : 'Pendaftaran mitra baru',
      body: `${who.join(' ')} menunggu verifikasi${resubmit ? ' setelah perbaikan' : ''}.`,
      data: { applicationId: app.id, partnerType: app.type },
    });
  }

  /** Kendaraan kurir untuk ditampilkan ke pelanggan/warung ("Honda Beat · D 4821 XY"). */
  async courierVehicles(
    courierIds: string[],
  ): Promise<Map<string, { brand: string; plate: string; color: string; rating: number | null }>> {
    if (!courierIds.length) return new Map();
    const rows = await this.prisma.partnerApplication.findMany({
      where: { userId: { in: courierIds }, type: 'COURIER' },
      select: {
        userId: true,
        vehicleBrand: true,
        vehiclePlate: true,
        vehicleColor: true,
        ratingSum: true,
        ratingCount: true,
      },
    });
    return new Map(
      rows.map((r) => [
        r.userId,
        {
          brand: r.vehicleBrand ?? '',
          plate: r.vehiclePlate ?? '',
          color: r.vehicleColor ?? '',
          rating: r.ratingCount ? Math.round((r.ratingSum / r.ratingCount) * 10) / 10 : null,
        },
      ]),
    );
  }

  /** Rating kurir baru (Fase 9) — rata-rata tampil ke pelanggan ("★ 4,8"). */
  async addCourierRating(
    courierId: string,
    stars: number,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    await tx.partnerApplication.updateMany({
      where: { userId: courierId, type: 'COURIER' },
      data: { ratingSum: { increment: stars }, ratingCount: { increment: 1 } },
    });
  }

  /**
   * Job pembersih: akun mitra yang tidak pernah memverifikasi email (UNVERIFIED) > 24 jam dihapus
   * beserta berkasnya. Akun yang sudah terverifikasi TIDAK dihapus walau masih DRAFT — mereka
   * mendapat email pengingat (`remindStaleDrafts`).
   */
  async purgeAbandonedDrafts(olderThan: Date): Promise<number> {
    const drafts = await this.prisma.partnerApplication.findMany({
      where: { status: 'DRAFT', createdAt: { lt: olderThan }, user: { status: 'UNVERIFIED' } },
      select: { userId: true },
      take: 200,
    });
    for (const { userId } of drafts) {
      await this.prisma.$transaction(async (tx) => {
        await this.uploads.releaseAllForOwner(userId, tx);
        await this.users.hardDelete(userId, tx);
      });
    }
    return drafts.length;
  }

  /**
   * Job harian: kirim email pengingat ke mitra terverifikasi yang pendaftarannya masih DRAFT
   * (lihat `DRAFT_REMINDERS`). Klaim per baris lewat UPDATE bersyarat → aman bila beberapa
   * instance menjalankan job bersamaan (email tidak terkirim dobel).
   */
  async remindStaleDrafts(now: Date = new Date()): Promise<number> {
    const apps = await this.prisma.partnerApplication.findMany({
      where: {
        status: 'DRAFT',
        user: { status: 'ACTIVE' },
        OR: [
          {
            draftReminderCount: 0,
            createdAt: { lt: new Date(now.getTime() - DRAFT_REMINDERS.firstAfterMs) },
          },
          {
            draftReminderCount: { gte: 1, lt: DRAFT_REMINDERS.max },
            draftRemindedAt: { lt: new Date(now.getTime() - DRAFT_REMINDERS.secondAfterMs) },
          },
        ],
      },
      include: { items: { include: { asset: true } }, user: true },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
    let sent = 0;
    for (const app of apps) {
      const claimed = await this.prisma.partnerApplication.updateMany({
        where: { id: app.id, status: 'DRAFT', draftReminderCount: app.draftReminderCount },
        data: { draftReminderCount: { increment: 1 }, draftRemindedAt: now },
      });
      if (claimed.count !== 1) continue;
      const missing = await this.missingKinds(app);
      await this.mail.enqueue(
        'partner.complete_registration',
        { email: app.user.email, name: app.user.name },
        {
          name: app.user.name,
          partnerLabel: app.type === 'MERCHANT' ? 'warung' : 'kurir',
          missing: missing.length
            ? missing
                .map((k) => `• ${k === 'WORK_AREA' ? 'Wilayah kerja' : ITEM_LABELS[k]}`)
                .join('\n')
            : '• Semua data sudah lengkap — tinggal tekan "Kirim untuk ditinjau".',
        },
      );
      sent++;
    }
    return sent;
  }

  // ───────────── Respons ─────────────

  async toResponse(
    app: AppWithItems,
    opts: { includeDocumentUrls: boolean },
  ): Promise<PartnerApplicationResponse> {
    const rule = PARTNER_KINDS[app.type];
    const user = await this.users.findById(app.userId);
    const [shop, bank, work] = await Promise.all([
      app.type === 'MERCHANT' ? this.shops.summaryForOwner(app.userId) : null,
      this.bankAccounts.list(app.userId),
      app.type === 'COURIER' ? this.workAreas.get(app.userId) : null,
    ]);
    const areaRef = (id: string) => {
      const a = work?.areas.find((x) => x.id === id);
      return { id, name: a?.name ?? '' };
    };
    const byKind = new Map(app.items.map((i) => [i.kind, i]));
    const items = allowedKinds(app.type).map((kind) => {
      const item = byKind.get(kind);
      const provided = DOCUMENT_KINDS.has(kind) ? !!item?.assetId : !!item;
      return {
        kind,
        label: kind === 'KTP' && app.type === 'MERCHANT' ? 'Foto KTP pemilik' : ITEM_LABELS[kind],
        status: item?.status ?? 'PENDING',
        reason: item?.reason ?? null,
        required: rule.required.includes(kind),
        provided,
        editable: this.isEditable(app, kind),
        fixed: this.isFixed(app, item),
        documentUrl:
          opts.includeDocumentUrls && item?.asset ? this.uploads.privateUrl(item.asset) : null,
      };
    });
    return {
      id: app.id,
      type: app.type,
      status: app.status,
      submittedAt: app.submittedAt,
      emailVerifiedAt: user?.emailVerifiedAt ?? null,
      reviewedAt: app.reviewedAt,
      items,
      missing: [
        ...items.filter((i) => i.required && !i.provided).map((i) => i.kind),
        ...(work && !work.primaryAreaId ? ['WORK_AREA' as const] : []),
      ],
      shop,
      vehicle:
        app.type === 'COURIER' && app.vehicleType
          ? {
              vehicleType: app.vehicleType,
              brand: app.vehicleBrand ?? '',
              year: app.vehicleYear ?? 0,
              plate: app.vehiclePlate ?? '',
              color: app.vehicleColor ?? '',
            }
          : null,
      workAreas: work
        ? {
            primary: work.primaryAreaId ? areaRef(work.primaryAreaId) : null,
            additional: work.additionalAreaIds.map(areaRef),
          }
        : null,
      bankAccount: bank.find((b) => b.isPrimary) ?? null,
    };
  }

  async load(userId: string): Promise<AppWithItems> {
    const app = await this.prisma.partnerApplication.findUnique({
      where: { userId },
      include: { items: { include: { asset: true } } },
    });
    if (!app) throw new NotFoundException();
    return app;
  }

  // ───────────── Aturan ─────────────

  isEditable(
    app: Pick<PartnerApplication, 'status'> & { items: ApplicationItem[] },
    kind: ApplicationItemKind,
  ): boolean {
    if (app.status === 'DRAFT') return true;
    if (app.status !== 'NEEDS_FIX') return false;
    return app.items.some((i) => i.kind === kind && i.status === 'NEEDS_FIX');
  }

  private assertEditable(app: AppWithItems, kinds: ApplicationItemKind[]): void {
    if (!kinds.some((k) => this.isEditable(app, k))) throw this.notEditable();
  }

  private assertType(app: PartnerApplication, type: 'MERCHANT' | 'COURIER'): void {
    if (app.type !== type) {
      throw new AppException(
        ErrorCode.FORBIDDEN,
        'Langkah ini bukan untuk jenis pendaftaranmu.',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  /** Item wajib yang belum diisi (+ `WORK_AREA` untuk kurir tanpa wilayah utama). */
  private async missingKinds(app: AppWithItems): Promise<(ApplicationItemKind | 'WORK_AREA')[]> {
    const byKind = new Map(app.items.map((i) => [i.kind, i]));
    const missing: (ApplicationItemKind | 'WORK_AREA')[] = PARTNER_KINDS[app.type].required.filter(
      (k) => {
        const item = byKind.get(k);
        return DOCUMENT_KINDS.has(k) ? !item?.assetId : !item;
      },
    );
    if (app.type === 'COURIER' && !(await this.workAreas.hasPrimary(app.userId))) {
      missing.push('WORK_AREA');
    }
    return missing;
  }

  private async assertComplete(app: AppWithItems): Promise<void> {
    const missing = await this.missingKinds(app);
    if (missing.length) {
      throw new AppException(
        ErrorCode.APPLICATION_INCOMPLETE,
        'Lengkapi data & dokumen wajib terlebih dahulu.',
        HttpStatus.BAD_REQUEST,
        { missing },
      );
    }
  }

  /** Data non-berkas ditandai terisi; bila sebelumnya NEEDS_FIX → kembali PENDING. */
  private async markProvided(
    app: AppWithItems,
    kinds: ApplicationItemKind[],
    tx: Prisma.TransactionClient = this.prisma,
  ) {
    for (const kind of kinds) {
      const current = app.items.find((i) => i.kind === kind);
      if (current && app.status === 'NEEDS_FIX' && current.status !== 'NEEDS_FIX') continue;
      await tx.applicationItem.upsert({
        where: { applicationId_kind: { applicationId: app.id, kind } },
        create: { applicationId: app.id, kind },
        update: { status: 'PENDING', reason: null, reviewedAt: null },
      });
    }
  }

  /**
   * Item yang ditandai NEEDS_FIX lalu diperbaiki: kembali PENDING tanpa `reviewedAt` dan diubah
   * setelah pendaftaran ditinjau. Item yang tidak diputuskan admin tidak tersentuh setelahnya.
   */
  private isFixed(
    app: Pick<AppWithItems, 'status' | 'reviewedAt'>,
    item: { status: string; reviewedAt: Date | null; updatedAt: Date } | undefined,
  ): boolean {
    if (app.status !== 'NEEDS_FIX' || !app.reviewedAt || !item) return false;
    return item.status === 'PENDING' && !item.reviewedAt && item.updatedAt > app.reviewedAt;
  }

  private notEditable(): AppException {
    return new AppException(
      ErrorCode.APPLICATION_NOT_EDITABLE,
      'Data pendaftaran tidak bisa diubah pada tahap ini.',
      HttpStatus.CONFLICT,
    );
  }
}
