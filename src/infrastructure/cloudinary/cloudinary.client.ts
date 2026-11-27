import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { cloudinaryConfig, type CloudinaryConfig } from '@/config/cloudinary.config';

export const CLOUDINARY_CLIENT = Symbol('CLOUDINARY_CLIENT');

export type DeliveryType = 'upload' | 'authenticated';

export interface CloudinaryResource {
  publicId: string;
  version: number;
  format: string;
  bytes: number;
  width?: number;
  height?: number;
  type: DeliveryType;
  /** MD5 isi berkas — dipakai mendeteksi bukti transfer yang dipakai ulang. */
  etag?: string;
}

/** Port ke Cloudinary Admin API (di-mock di test). */
export interface CloudinaryClient {
  /** null bila aset tidak ada. */
  getResource(publicId: string, type: DeliveryType): Promise<CloudinaryResource | null>;
  deleteResources(publicIds: string[], type: DeliveryType): Promise<void>;
}

const TIMEOUT_MS = 10_000;

@Injectable()
export class CloudinaryHttpClient implements CloudinaryClient {
  constructor(@Inject(cloudinaryConfig.KEY) private readonly cfg: CloudinaryConfig) {}

  async getResource(publicId: string, type: DeliveryType): Promise<CloudinaryResource | null> {
    const res = await this.request(
      'GET',
      `/resources/image/${type}/${publicId.split('/').map(encodeURIComponent).join('/')}`,
    );
    if (res.status === 404) return null;
    if (!res.ok) throw this.unavailable(res.status);
    const r = (await res.json()) as {
      public_id: string;
      version: number;
      format: string;
      bytes: number;
      width?: number;
      height?: number;
      type: DeliveryType;
      etag?: string;
    };
    return {
      publicId: r.public_id,
      version: r.version,
      format: r.format,
      bytes: r.bytes,
      width: r.width,
      height: r.height,
      type: r.type,
      etag: r.etag,
    };
  }

  async deleteResources(publicIds: string[], type: DeliveryType): Promise<void> {
    if (!publicIds.length) return;
    const qs = new URLSearchParams();
    for (const id of publicIds) qs.append('public_ids[]', id);
    const res = await this.request('DELETE', `/resources/image/${type}?${qs.toString()}`);
    if (!res.ok) throw this.unavailable(res.status);
  }

  private async request(method: string, path: string): Promise<Response> {
    if (!this.cfg.enabled) throw this.unavailable();
    const auth = Buffer.from(`${this.cfg.apiKey}:${this.cfg.apiSecret}`).toString('base64');
    try {
      return await fetch(`https://api.cloudinary.com/v1_1/${this.cfg.cloudName}${path}`, {
        method,
        headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw this.unavailable();
    }
  }

  private unavailable(status?: number): AppException {
    return new AppException(
      ErrorCode.SERVICE_UNAVAILABLE,
      'Layanan unggah sedang tidak tersedia. Coba lagi nanti.',
      HttpStatus.SERVICE_UNAVAILABLE,
      status ? { upstreamStatus: status } : null,
    );
  }
}
