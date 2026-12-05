import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { randomToken } from '@/common/utils/crypto';
import { cloudinaryConfig, type CloudinaryConfig } from '@/config/cloudinary.config';
import {
  CLOUDINARY_CLIENT,
  type CloudinaryClient,
  type CloudinaryResource,
  type DeliveryType,
} from '@/infrastructure/cloudinary/cloudinary.client';
import {
  privateDownloadUrl,
  publicImageUrl,
  signCloudinaryParams,
} from '@/infrastructure/cloudinary/cloudinary-signing';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Prisma, UploadedAsset } from '@/infrastructure/prisma/generated/client';
import type { UploadPurpose, UserRole } from '@/infrastructure/prisma/generated/enums';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { RateLimiterService } from '@/infrastructure/redis/rate-limiter.service';
import { PURPOSE_RULES, purposeFolder, purposePublicId } from './upload-purposes';
import type { UploadSignatureResponse } from './uploads.dto';

export interface AssetJob {
  publicId: string;
  deliveryType: DeliveryType;
}

export const ORPHAN_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Alur (task.md 0c): FE minta signature → unggah langsung ke Cloudinary → kirim `publicId`
 * ke endpoint domain → backend memverifikasi aset (pemilik, purpose, format, ukuran) via
 * Admin API sebelum dipakai. API secret tidak pernah keluar dari backend.
 */
@Injectable()
export class UploadsService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimiterService,
    @Inject(CLOUDINARY_CLIENT) private readonly cloudinary: CloudinaryClient,
    @Inject(cloudinaryConfig.KEY) private readonly cfg: CloudinaryConfig,
    @InjectQueue(QueueName.ASSETS) private readonly queue: Queue<AssetJob>,
  ) {}

  async onModuleInit(): Promise<void> {
    // Hapus aset yatim setiap hari 03.00 WIB.
    await this.queue.upsertJobScheduler(
      'cleanup-orphans',
      { pattern: '0 3 * * *', tz: 'Asia/Jakarta' },
      { name: 'cleanup-orphans' },
    );
  }

  /** PARTNER_DOCUMENT: merchant/kurir yang sudah masuk, termasuk yang pendaftarannya masih DRAFT. */
  async createSignature(
    owner: { id: string; role: UserRole },
    purpose: UploadPurpose,
  ): Promise<UploadSignatureResponse> {
    const rule = PURPOSE_RULES[purpose];
    if (!rule.roles.includes(owner.role)) {
      throw new AppException(
        ErrorCode.UPLOAD_PURPOSE_FORBIDDEN,
        'Kamu tidak bisa mengunggah berkas untuk keperluan ini.',
        HttpStatus.FORBIDDEN,
      );
    }
    return this.issueSignature(owner.id, owner.id, purpose);
  }

  /**
   * Admin mengunggah berkas atas nama pengguna lain (mis. dokumen mitra dari detail verifikasi):
   * aset dimiliki `ownerId` (agar lolos `verify` saat dilampirkan), batas laju dihitung per admin.
   * Otorisasi (admin & target yang sah) dilakukan pemanggil.
   */
  async createSignatureOnBehalf(
    ownerId: string,
    actorId: string,
    purpose: UploadPurpose,
  ): Promise<UploadSignatureResponse> {
    return this.issueSignature(ownerId, actorId, purpose);
  }

  private async issueSignature(
    ownerId: string,
    actorId: string,
    purpose: UploadPurpose,
  ): Promise<UploadSignatureResponse> {
    const rule = PURPOSE_RULES[purpose];
    if (!this.cfg.enabled) {
      throw new AppException(
        ErrorCode.SERVICE_UNAVAILABLE,
        'Layanan unggah sedang tidak tersedia.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    const rate = await this.limiter.hit(`rl:upload-sign:${actorId}`, 30, 10 * 60);
    if (!rate.allowed) {
      throw new AppException(
        ErrorCode.TOO_MANY_REQUESTS,
        'Terlalu banyak permintaan unggah. Coba lagi nanti.',
        HttpStatus.TOO_MANY_REQUESTS,
        { retryAfterSec: rate.retryAfterSec },
      );
    }

    const folder = purposeFolder(this.cfg.rootFolder, purpose);
    const publicId = purposePublicId(this.cfg.rootFolder, purpose, ownerId, randomToken(12));
    await this.prisma.uploadedAsset.create({
      data: { ownerId, purpose, publicId, deliveryType: rule.delivery },
    });

    // Semua parameter ini ikut ditandatangani — FE tidak bisa mengubah tujuan/format.
    // asset_folder: folder di Media Library (akun dynamic folder mode; public_id saja tidak
    // menaruh aset ke folder).
    const params = {
      timestamp: Math.floor(Date.now() / 1000),
      public_id: publicId,
      asset_folder: folder,
      type: rule.delivery,
      allowed_formats: rule.formats.join(','),
    };
    return {
      uploadUrl: `https://api.cloudinary.com/v1_1/${this.cfg.cloudName}/image/upload`,
      cloudName: this.cfg.cloudName,
      apiKey: this.cfg.apiKey,
      params,
      signature: signCloudinaryParams(params, this.cfg.apiSecret),
      folder,
      publicId,
      type: rule.delivery,
      maxFileBytes: this.cfg.maxFileBytes,
      expiresInSec: this.cfg.signatureTtlSec,
    };
  }

  /**
   * Verifikasi aset yang dikirim FE (tanpa menulis DB). Panggil SEBELUM transaksi domain,
   * lalu `markAttached` di dalam transaksi tersebut.
   */
  async verify(
    ownerId: string,
    purpose: UploadPurpose,
    publicId: string,
  ): Promise<{ asset: UploadedAsset; resource: CloudinaryResource }> {
    const asset = await this.prisma.uploadedAsset.findUnique({ where: { publicId } });
    // Pemilik & purpose harus sama dengan saat signature diterbitkan (anti-IDOR).
    if (
      !asset ||
      asset.ownerId !== ownerId ||
      asset.purpose !== purpose ||
      asset.status !== 'PENDING'
    ) {
      throw this.invalid('Berkas tidak ditemukan. Unggah ulang.');
    }
    const resource = await this.cloudinary.getResource(
      publicId,
      asset.deliveryType as DeliveryType,
    );
    if (!resource) throw this.invalid('Berkas belum selesai diunggah. Coba lagi.');

    const rule = PURPOSE_RULES[purpose];
    const badFormat = !rule.formats.includes(resource.format.toLowerCase());
    const tooLarge = resource.bytes > this.cfg.maxFileBytes;
    if (badFormat || tooLarge) {
      await this.discard(asset);
      throw this.invalid(
        tooLarge
          ? 'Ukuran berkas maksimal 5 MB.'
          : `Format berkas harus ${rule.formats.join('/').toUpperCase()}.`,
      );
    }
    return { asset, resource };
  }

  async markAttached(
    asset: UploadedAsset,
    resource: CloudinaryResource,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<UploadedAsset> {
    return tx.uploadedAsset.update({
      where: { id: asset.id },
      data: {
        status: 'ATTACHED',
        attachedAt: new Date(),
        version: resource.version,
        format: resource.format.toLowerCase(),
        bytes: resource.bytes,
        width: resource.width ?? null,
        height: resource.height ?? null,
      },
    });
  }

  /** Aset lama yang diganti: hapus dari DB & antre penghapusan di Cloudinary. */
  async release(
    assetId: string | null | undefined,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    if (!assetId) return;
    const asset = await tx.uploadedAsset.findUnique({ where: { id: assetId } });
    if (!asset) return;
    await tx.uploadedAsset.delete({ where: { id: assetId } });
    await this.enqueueDelete(asset);
  }

  /** Lepas semua aset milik user (mis. draft pendaftaran yang dihapus). */
  async releaseAllForOwner(
    ownerId: string,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    const assets = await tx.uploadedAsset.findMany({ where: { ownerId }, select: { id: true } });
    for (const a of assets) await this.release(a.id, tx);
  }

  /** URL CDN publik (menu, banner, avatar, kategori). Aset SVG selalu dikirim sebagai PNG. */
  publicUrl(
    asset:
      (Pick<UploadedAsset, 'publicId' | 'version'> & { format?: string | null }) | null | undefined,
    width?: number,
  ): string | null {
    if (!asset) return null;
    return publicImageUrl({
      cloudName: this.cfg.cloudName,
      publicId: asset.publicId,
      version: asset.version,
      width,
      rasterize: asset.format?.toLowerCase() === 'svg',
    });
  }

  /** URL aset privat berumur ≤10 menit — HANYA setelah cek otorisasi pemanggil. */
  privateUrl(asset: Pick<UploadedAsset, 'publicId' | 'format'> | null | undefined): string | null {
    if (!asset?.format) return null;
    return privateDownloadUrl({
      cloudName: this.cfg.cloudName,
      apiKey: this.cfg.apiKey,
      apiSecret: this.cfg.apiSecret,
      publicId: asset.publicId,
      format: asset.format,
      expiresAt: Math.floor(Date.now() / 1000) + this.cfg.privateUrlTtlSec,
    });
  }

  /** Dipakai job harian: aset PENDING > 24 jam. */
  async cleanupOrphans(now = Date.now()): Promise<number> {
    const orphans = await this.prisma.uploadedAsset.findMany({
      where: { status: 'PENDING', createdAt: { lt: new Date(now - ORPHAN_TTL_MS) } },
      take: 500,
    });
    for (const asset of orphans) await this.discard(asset);
    return orphans.length;
  }

  async deleteRemote(job: AssetJob): Promise<void> {
    await this.cloudinary.deleteResources([job.publicId], job.deliveryType);
  }

  private async discard(asset: UploadedAsset): Promise<void> {
    await this.prisma.uploadedAsset.deleteMany({ where: { id: asset.id } });
    await this.enqueueDelete(asset);
  }

  private async enqueueDelete(
    asset: Pick<UploadedAsset, 'publicId' | 'deliveryType'>,
  ): Promise<void> {
    await this.queue.add(
      'delete',
      { publicId: asset.publicId, deliveryType: asset.deliveryType as DeliveryType },
      {
        attempts: 5,
        backoff: { type: 'exponential', delay: 10_000 },
        removeOnComplete: true,
        removeOnFail: 200,
      },
    );
  }

  private invalid(message: string): AppException {
    return new AppException(ErrorCode.UPLOAD_INVALID, message, HttpStatus.BAD_REQUEST);
  }
}
