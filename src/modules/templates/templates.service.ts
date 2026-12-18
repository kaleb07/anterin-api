import { HttpStatus, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { isPrismaKnownError } from '@/common/filters/prisma-error.mapper';
import { renderHtml, renderText } from '@/common/utils/template';
import {
  DEFAULT_EMAIL_TEMPLATES,
  type EmailTemplateKey,
} from '@/infrastructure/mail/default-templates';
import { MailService } from '@/infrastructure/mail/mail.service';
import type { EmailTemplateSource } from '@/infrastructure/mail/mail.types';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Template, TemplateVersion } from '@/infrastructure/prisma/generated/client';
import type { TemplateKind } from '@/infrastructure/prisma/generated/enums';
import { AuditService } from '@/modules/audit/audit.service';
import {
  DEFAULT_PUSH_BODY,
  DEFAULT_PUSH_TITLE,
  PUSH_TEMPLATE_CATALOG,
  PUSH_TEMPLATE_PREFIX,
  pushTemplateKey,
} from '@/modules/push/push-template-catalog';
import type { PushTemplateSource } from '@/modules/push/push.types';
import { UsersService } from '@/modules/users/users.service';
import { sampleFor, sanitizeTemplateHtml, unknownVariables } from './template-sanitizer';

/** Judul & catatan internal template email bawaan (A10). */
const EMAIL_META: Record<EmailTemplateKey, { title: string; description: string }> = {
  'auth.verify_email': {
    title: 'OTP verifikasi email',
    description: 'Dikirim saat pendaftaran dan verifikasi ulang email.',
  },
  'auth.reset_password': {
    title: 'Reset kata sandi',
    description: 'Kode OTP untuk alur Lupa kata sandi.',
  },
  'auth.change_email': {
    title: 'Konfirmasi email baru',
    description: 'Kode OTP saat pengguna mengganti email.',
  },
  'auth.email_changed': {
    title: 'Email akun diubah',
    description: 'Pemberitahuan ke email lama setelah email diganti.',
  },
  'auth.password_changed': {
    title: 'Kata sandi diubah',
    description: 'Pemberitahuan setelah kata sandi diganti.',
  },
  'partner.approved': {
    title: 'Pendaftaran mitra disetujui',
    description: 'Dikirim ke merchant atau kurir yang disetujui admin.',
  },
  'partner.needs_fix': {
    title: 'Pendaftaran perlu diperbaiki',
    description: 'Daftar perbaikan dari admin untuk calon mitra.',
  },
  'partner.complete_registration': {
    title: 'Pengingat lengkapi pendaftaran',
    description:
      'Dikirim ke merchant/kurir terverifikasi yang pendaftarannya masih DRAFT (hari ke-2 & ke-7).',
  },
  'wallet.topup_approved': {
    title: 'Top up disetujui',
    description: 'Dikirim setelah admin menyetujui top up.',
  },
  'wallet.topup_rejected': {
    title: 'Top up ditolak',
    description: 'Dikirim saat bukti transfer ditolak.',
  },
  'wallet.withdrawal_completed': {
    title: 'Penarikan ditransfer',
    description: 'Dikirim setelah admin mentransfer penarikan.',
  },
  'wallet.withdrawal_rejected': {
    title: 'Penarikan ditolak',
    description: 'Dikirim saat penarikan ditolak; saldo kembali.',
  },
  'ticket.resolved': {
    title: 'Laporan kendala diputuskan',
    description: 'Keputusan admin atas laporan pelanggan.',
  },
};

/** Halaman legal bawaan — isi belum final (placeholder sesuai desain). */
const DEFAULT_PAGES: { key: string; title: string; description: string; html: string }[] = [
  {
    key: 'terms',
    title: 'Syarat & ketentuan',
    description: 'Halaman legal di menu Akun (12h).',
    html: '<h1>Syarat &amp; ketentuan</h1><p>[Isi syarat &amp; ketentuan belum final.]</p>',
  },
  {
    key: 'privacy',
    title: 'Kebijakan privasi',
    description: 'Cara Antarin mengumpulkan & memakai data pengguna.',
    html: '<h1>Kebijakan privasi</h1><p>[Isi kebijakan privasi belum final.]</p>',
  },
  {
    key: 'partner-terms',
    title: 'Syarat mitra (merchant & kurir)',
    description: 'Ketentuan komisi, potongan, dan kewajiban mitra.',
    html: '<h1>Syarat mitra</h1><p>[Isi syarat mitra belum final.]</p>',
  },
];

const CACHE_MS = 60_000;
/** Panjang teks template push (sebelum render; variabel ikut dihitung). */
const PUSH_TEMPLATE_TITLE_MAX = 150;
const PUSH_TEMPLATE_BODY_MAX = 500;

export interface TemplateSummary {
  id: string;
  kind: TemplateKind;
  key: string;
  title: string;
  description: string | null;
  status: 'ACTIVE' | 'DRAFT';
  activeVersion: number | null;
  /** Ada draf yang belum diterbitkan. */
  hasDraft: boolean;
  updatedAt: Date;
}

/**
 * Template email, halaman legal & teks push (A10): setiap simpan = draf, "Terbitkan" = versi aktif;
 * versi lama tetap bisa dilihat & diterbitkan ulang. HTML disanitasi (allowlist) sebelum disimpan,
 * nilai variabel selalu di-escape saat render. Template push = teks biasa (judul di `subject`, isi
 * di `html`). Template email & push bawaan disalin ke DB saat boot.
 */
@Injectable()
export class TemplatesService implements OnModuleInit, EmailTemplateSource, PushTemplateSource {
  private cache = new Map<
    string,
    { value: { subject: string; html: string } | null; expiresAt: number }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly users: UsersService,
  ) {}

  async onModuleInit(): Promise<void> {
    const seeds = [
      ...(Object.keys(DEFAULT_EMAIL_TEMPLATES) as EmailTemplateKey[]).map((key) => ({
        kind: 'EMAIL' as const,
        key,
        ...EMAIL_META[key],
        subject: DEFAULT_EMAIL_TEMPLATES[key].subject,
        html: sanitizeTemplateHtml(DEFAULT_EMAIL_TEMPLATES[key].html),
        variables: [...DEFAULT_EMAIL_TEMPLATES[key].variables],
      })),
      ...DEFAULT_PAGES.map((p) => ({
        ...p,
        kind: 'PAGE' as const,
        subject: null,
        variables: [] as string[],
      })),
      ...Object.entries(PUSH_TEMPLATE_CATALOG).map(([type, m]) => ({
        kind: 'PUSH' as const,
        key: pushTemplateKey(type),
        title: m.title,
        description: m.description,
        subject: DEFAULT_PUSH_TITLE,
        html: DEFAULT_PUSH_BODY,
        variables: m.variables,
      })),
    ];
    const rows = await this.prisma.template.findMany({
      select: { id: true, key: true, kind: true, variables: true },
    });
    const existing = new Set(rows.map((t) => t.key));
    // Variabel template push mengikuti katalog di kode (variabel baru langsung bisa dipakai admin).
    for (const r of rows) {
      if (r.kind !== 'PUSH') continue;
      const vars = PUSH_TEMPLATE_CATALOG[r.key.slice(PUSH_TEMPLATE_PREFIX.length)]?.variables;
      if (vars && vars.join() !== r.variables.join()) {
        await this.prisma.template.update({ where: { id: r.id }, data: { variables: vars } });
      }
    }
    for (const s of seeds.filter((x) => !existing.has(x.key))) {
      try {
        await this.prisma.template.create({
          data: {
            kind: s.kind,
            key: s.key,
            title: s.title,
            description: s.description,
            variables: s.variables,
            activeVersion: 1,
            versions: {
              create: { version: 1, subject: s.subject, html: s.html, publishedAt: new Date() },
            },
          },
        });
      } catch (err) {
        if (!(isPrismaKnownError(err) && err.code === 'P2002')) throw err; // instance lain lebih dulu
      }
    }
  }

  /** EmailTemplateSource — versi ACTIVE untuk MailProcessor (cache 60 dtk). */
  resolve(key: string): Promise<{ subject: string; html: string } | null> {
    return this.active(key, 'EMAIL');
  }

  /** PushTemplateSource — teks push aktif untuk type notifikasi (cache 60 dtk). */
  async resolvePush(type: string): Promise<{ title: string; body: string } | null> {
    const v = await this.active(pushTemplateKey(type), 'PUSH');
    return v ? { title: v.subject, body: v.html } : null;
  }

  private async active(
    key: string,
    kind: TemplateKind,
  ): Promise<{ subject: string; html: string } | null> {
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value;
    const t = await this.prisma.template.findUnique({ where: { key } });
    let value: { subject: string; html: string } | null = null;
    if (t?.kind === kind && t.activeVersion) {
      const v = await this.version(t.id, t.activeVersion);
      value = { subject: v.subject ?? '', html: v.html };
    }
    this.cache.set(key, { value, expiresAt: Date.now() + CACHE_MS });
    return value;
  }

  async list(
    kind?: TemplateKind,
  ): Promise<{ items: TemplateSummary[]; counts: Record<'ALL' | TemplateKind, number> }> {
    const all = await this.prisma.template.findMany({
      include: { versions: { select: { version: true, publishedAt: true } } },
      orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }],
    });
    const items = all
      .filter((t) => !kind || t.kind === kind)
      .map((t): TemplateSummary => ({
        id: t.id,
        kind: t.kind,
        key: t.key,
        title: t.title,
        description: t.description,
        status: t.activeVersion ? 'ACTIVE' : 'DRAFT',
        activeVersion: t.activeVersion,
        hasDraft: t.versions.some((v) => !v.publishedAt && v.version > (t.activeVersion ?? 0)),
        updatedAt: t.updatedAt,
      }));
    return {
      items,
      counts: {
        ALL: all.length,
        EMAIL: all.filter((t) => t.kind === 'EMAIL').length,
        PAGE: all.filter((t) => t.kind === 'PAGE').length,
        PUSH: all.filter((t) => t.kind === 'PUSH').length,
      },
    };
  }

  async detail(id: string) {
    const t = await this.prisma.template.findUnique({
      where: { id },
      include: { versions: { orderBy: { version: 'desc' } } },
    });
    if (!t) throw new NotFoundException();
    const active = t.versions.find((v) => v.version === t.activeVersion) ?? null;
    const draft =
      t.versions.find((v) => !v.publishedAt && v.version > (t.activeVersion ?? 0)) ?? null;
    const editors = await this.names(t.versions.map((v) => v.createdById).concat(t.updatedById));
    return {
      id: t.id,
      kind: t.kind,
      key: t.key,
      title: t.title,
      description: t.description,
      variables: t.variables,
      status: t.activeVersion ? 'ACTIVE' : 'DRAFT',
      activeVersion: t.activeVersion,
      active: active ? this.versionView(active) : null,
      draft: draft ? this.versionView(draft) : null,
      updatedAt: t.updatedAt,
      updatedBy: t.updatedById
        ? { id: t.updatedById, name: editors.get(t.updatedById) ?? '' }
        : null,
      versions: t.versions.map((v) => ({
        version: v.version,
        status: v.version === t.activeVersion ? 'ACTIVE' : v.publishedAt ? 'ARCHIVED' : 'DRAFT',
        createdAt: v.createdAt,
        createdBy: v.createdById ? (editors.get(v.createdById) ?? null) : null,
        publishedAt: v.publishedAt,
      })),
    };
  }

  /** Versi lama tetap bisa dilihat (AC Fase 10). */
  async getVersion(id: string, version: number) {
    return this.versionView(await this.version(id, version));
  }

  /** "Template baru" — hanya halaman (template email terikat ke kunci di kode). */
  async createPage(
    adminId: string,
    dto: { key: string; title: string; description?: string; html: string },
  ) {
    const html = this.cleanHtml(dto.html, []);
    try {
      const t = await this.prisma.$transaction(async (tx) => {
        const created = await tx.template.create({
          data: {
            kind: 'PAGE',
            key: dto.key,
            title: dto.title,
            description: dto.description ?? null,
            updatedById: adminId,
            versions: { create: { version: 1, html, createdById: adminId } },
          },
        });
        await this.audit.record(
          {
            actorId: adminId,
            action: 'template.create',
            entityType: 'template',
            entityId: created.id,
            after: { key: dto.key },
          },
          tx,
        );
        return created;
      });
      return this.detail(t.id);
    } catch (err) {
      if (isPrismaKnownError(err) && err.code === 'P2002') {
        throw this.invalid('key', 'Key template sudah dipakai.');
      }
      throw err;
    }
  }

  /** "Simpan draf": membuat versi baru, atau memperbarui draf yang sudah ada. */
  async saveDraft(
    adminId: string,
    id: string,
    dto: { title?: string; description?: string; subject?: string; html: string },
  ) {
    const t = await this.prisma.template.findUnique({ where: { id }, include: { versions: true } });
    if (!t) throw new NotFoundException();
    if (t.kind === 'EMAIL' && !dto.subject)
      throw this.invalid('subject', 'Subjek email wajib diisi.');
    if (t.kind === 'PUSH' && !dto.subject?.trim())
      throw this.invalid('subject', 'Judul notifikasi wajib diisi.');
    if (t.kind === 'PUSH' && dto.subject && dto.subject.length > PUSH_TEMPLATE_TITLE_MAX)
      throw this.invalid('subject', `Judul maksimal ${PUSH_TEMPLATE_TITLE_MAX} karakter.`);
    if (dto.subject) {
      const unknown = unknownVariables(dto.subject, t.variables);
      if (unknown.length)
        throw this.invalid('subject', `Variabel tidak dikenal: ${unknown.join(', ')}`);
    }
    const html = this.cleanContent(t.kind, dto.html, t.variables);
    const draft = t.versions.find((v) => !v.publishedAt && v.version > (t.activeVersion ?? 0));
    const nextVersion = Math.max(0, ...t.versions.map((v) => v.version)) + 1;
    await this.prisma.$transaction(async (tx) => {
      if (draft) {
        await tx.templateVersion.update({
          where: { id: draft.id },
          data: { subject: dto.subject ?? null, html, createdById: adminId, createdAt: new Date() },
        });
      } else {
        await tx.templateVersion.create({
          data: {
            templateId: id,
            version: nextVersion,
            subject: dto.subject ?? null,
            html,
            createdById: adminId,
          },
        });
      }
      await tx.template.update({
        where: { id },
        data: {
          ...(dto.title && { title: dto.title }),
          ...(dto.description !== undefined && { description: dto.description }),
          updatedById: adminId,
        },
      });
      await this.audit.record(
        {
          actorId: adminId,
          action: 'template.draft_save',
          entityType: 'template',
          entityId: id,
          after: { version: draft?.version ?? nextVersion },
        },
        tx,
      );
    });
    return this.detail(id);
  }

  /** "Terbitkan": draf (default) atau versi lama tertentu (kembalikan) jadi aktif. */
  async publish(adminId: string, id: string, version?: number) {
    const t = await this.prisma.template.findUnique({ where: { id }, include: { versions: true } });
    if (!t) throw new NotFoundException();
    const target =
      version !== undefined
        ? t.versions.find((v) => v.version === version)
        : t.versions.find((v) => !v.publishedAt && v.version > (t.activeVersion ?? 0));
    if (!target) {
      throw new AppException(
        ErrorCode.TEMPLATE_NOTHING_TO_PUBLISH,
        'Tidak ada draf untuk diterbitkan.',
        HttpStatus.CONFLICT,
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.templateVersion.update({
        where: { id: target.id },
        data: { publishedAt: target.publishedAt ?? new Date(), publishedById: adminId },
      });
      await tx.template.update({
        where: { id },
        data: { activeVersion: target.version, updatedById: adminId },
      });
      await this.audit.record(
        {
          actorId: adminId,
          action: 'template.publish',
          entityType: 'template',
          entityId: id,
          before: { activeVersion: t.activeVersion },
          after: { activeVersion: target.version },
        },
        tx,
      );
    });
    this.cache.delete(t.key);
    return this.detail(id);
  }

  /** Pratinjau (A10c/A10d) dengan data contoh — isi yang sedang diketik, draf, atau versi tertentu. */
  async preview(
    id: string,
    dto: { subject?: string; html?: string; version?: number; data?: Record<string, string> },
  ) {
    const t = await this.prisma.template.findUnique({ where: { id }, include: { versions: true } });
    if (!t) throw new NotFoundException();
    const content = this.contentFor(t, dto);
    const pushSample =
      t.kind === 'PUSH'
        ? PUSH_TEMPLATE_CATALOG[t.key.slice(PUSH_TEMPLATE_PREFIX.length)]?.sample
        : undefined;
    const vars = { ...sampleFor(t.variables), ...(pushSample ?? {}), ...(dto.data ?? {}) };
    return {
      subject: content.subject ? renderText(content.subject, vars) : null,
      // Push = teks biasa (perangkat menampilkan apa adanya); email/halaman = HTML ter-escape.
      html: t.kind === 'PUSH' ? renderText(content.html, vars) : renderHtml(content.html, vars),
      variables: t.variables,
      sample: vars,
    };
  }

  /** "Kirim email uji" ke email admin yang sedang login (lewat Brevo, data contoh). */
  async sendTest(adminId: string, id: string, version?: number): Promise<{ sentTo: string }> {
    const t = await this.prisma.template.findUnique({ where: { id }, include: { versions: true } });
    if (!t) throw new NotFoundException();
    if (t.kind !== 'EMAIL') throw this.invalid('id', 'Hanya template email yang bisa dikirim uji.');
    const admin = await this.users.findById(adminId);
    if (!admin) throw new NotFoundException();
    const content = this.contentFor(t, { version });
    await this.mail.enqueue(
      t.key as EmailTemplateKey,
      { email: admin.email, name: admin.name },
      sampleFor(t.variables),
      { override: { subject: `[UJI] ${content.subject ?? t.title}`, html: content.html } },
    );
    return { sentTo: admin.email };
  }

  /** Halaman legal publik (12h): versi aktif. */
  async page(key: string) {
    const t = await this.prisma.template.findUnique({ where: { key } });
    if (t?.kind !== 'PAGE' || !t.activeVersion) throw new NotFoundException();
    const v = await this.version(t.id, t.activeVersion);
    return {
      key: t.key,
      title: t.title,
      html: v.html,
      version: v.version,
      updatedAt: v.publishedAt ?? v.createdAt,
    };
  }

  // ───────────── Internal ─────────────

  private contentFor(
    t: Template & { versions: TemplateVersion[] },
    dto: { subject?: string; html?: string; version?: number },
  ): { subject: string | null; html: string } {
    if (dto.html !== undefined) {
      return {
        subject: dto.subject ?? null,
        html: this.cleanContent(t.kind, dto.html, t.variables),
      };
    }
    const v =
      dto.version !== undefined
        ? t.versions.find((x) => x.version === dto.version)
        : (t.versions.find((x) => !x.publishedAt && x.version > (t.activeVersion ?? 0)) ??
          t.versions.find((x) => x.version === t.activeVersion));
    if (!v) throw new NotFoundException();
    return { subject: v.subject, html: v.html };
  }

  /** Isi template: push = teks biasa (tanpa sanitasi HTML), selain itu HTML ter-sanitasi. */
  private cleanContent(kind: TemplateKind, raw: string, allowed: readonly string[]): string {
    if (kind !== 'PUSH') return this.cleanHtml(raw, allowed);
    const text = raw.replace(/\r\n?/g, '\n').trim();
    if (!text) throw this.invalid('html', 'Isi notifikasi wajib diisi.');
    if (text.length > PUSH_TEMPLATE_BODY_MAX)
      throw this.invalid('html', `Isi maksimal ${PUSH_TEMPLATE_BODY_MAX} karakter.`);
    const unknown = unknownVariables(text, allowed);
    if (unknown.length) throw this.invalid('html', `Variabel tidak dikenal: ${unknown.join(', ')}`);
    return text;
  }

  private cleanHtml(raw: string, allowed: readonly string[]): string {
    const html = sanitizeTemplateHtml(raw);
    if (!html.trim()) throw this.invalid('html', 'Isi template kosong setelah disanitasi.');
    const unknown = unknownVariables(html, allowed);
    if (unknown.length) throw this.invalid('html', `Variabel tidak dikenal: ${unknown.join(', ')}`);
    return html;
  }

  private async version(templateId: string, version: number): Promise<TemplateVersion> {
    const v = await this.prisma.templateVersion.findUnique({
      where: { templateId_version: { templateId, version } },
    });
    if (!v) throw new NotFoundException();
    return v;
  }

  private versionView(v: TemplateVersion) {
    return {
      version: v.version,
      subject: v.subject,
      html: v.html,
      lines: v.html.split('\n').length,
      createdAt: v.createdAt,
      publishedAt: v.publishedAt,
    };
  }

  private async names(ids: (string | null)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((x): x is string => !!x))];
    const users = await Promise.all(unique.map((id) => this.users.findById(id)));
    return new Map(unique.map((id, i) => [id, users[i]?.name ?? '']));
  }

  private invalid(field: string, message: string): AppException {
    return new AppException(
      ErrorCode.VALIDATION_ERROR,
      'Data yang dikirim tidak valid.',
      HttpStatus.BAD_REQUEST,
      [{ field, messages: [message] }],
    );
  }
}
