import type {
  CloudinaryClient,
  CloudinaryResource,
  DeliveryType,
} from '@/infrastructure/cloudinary/cloudinary.client';

/**
 * Pengganti Cloudinary Admin API di e2e. `upload()` mensimulasikan FE yang sudah mengunggah
 * berkas ke Cloudinary memakai signature dari backend.
 */
export class FakeCloudinary implements CloudinaryClient {
  readonly resources = new Map<string, CloudinaryResource>();
  readonly deleted: string[] = [];

  upload(
    signature: { publicId: string; type: string },
    file: { format?: string; bytes?: number; etag?: string } = {},
  ): void {
    this.resources.set(signature.publicId, {
      publicId: signature.publicId,
      version: 1_700_000_000,
      format: file.format ?? 'jpg',
      bytes: file.bytes ?? 120_000,
      width: 1200,
      height: 800,
      type: signature.type as DeliveryType,
      etag: file.etag ?? signature.publicId,
    });
  }

  getResource(publicId: string, type: DeliveryType): Promise<CloudinaryResource | null> {
    const r = this.resources.get(publicId);
    return Promise.resolve(r && r.type === type ? r : null);
  }

  deleteResources(publicIds: string[]): Promise<void> {
    for (const id of publicIds) {
      this.resources.delete(id);
      this.deleted.push(id);
    }
    return Promise.resolve();
  }
}
