import { registerAs } from '@nestjs/config';
import { validateEnv } from './env.schema';

/**
 * Cloudinary: signed upload dari FE (signature dibuat backend), aset privat bertipe
 * `authenticated`. `enabled=false` bila kredensial kosong (dev/test) — endpoint upload
 * akan menolak dengan 503, bukan crash.
 */
export const cloudinaryConfig = registerAs('cloudinary', () => {
  const env = validateEnv(process.env);
  const enabled = Boolean(
    env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET,
  );
  return {
    enabled,
    cloudName: env.CLOUDINARY_CLOUD_NAME ?? '',
    apiKey: env.CLOUDINARY_API_KEY ?? '',
    apiSecret: env.CLOUDINARY_API_SECRET ?? '',
    /** Prefix folder: `antarin/dev` atau `antarin/prod`. */
    rootFolder: `antarin/${env.CLOUDINARY_FOLDER_ENV}`,
    /** Masa berlaku signature upload (detik). */
    signatureTtlSec: 60 * 60,
    /** Masa berlaku signed URL aset privat (detik). */
    privateUrlTtlSec: 10 * 60,
    maxFileBytes: 5 * 1024 * 1024,
  };
});

export type CloudinaryConfig = ReturnType<typeof cloudinaryConfig>;
