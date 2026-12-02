import { createHash } from 'node:crypto';

export type SignableParams = Record<string, string | number | boolean | string[] | undefined>;

/**
 * Signature Cloudinary: parameter (kecuali file, cloud_name, resource_type, api_key) diurutkan
 * alfabetis, digabung `k=v&k=v`, ditambah API secret, lalu SHA-1 hex.
 * https://cloudinary.com/documentation/authentication_signatures
 */
export function signCloudinaryParams(params: SignableParams, apiSecret: string): string {
  const EXCLUDED = new Set(['file', 'cloud_name', 'resource_type', 'api_key', 'signature']);
  const toSign = Object.keys(params)
    .filter((k) => !EXCLUDED.has(k) && params[k] !== undefined && params[k] !== '')
    .sort()
    .map((k) => {
      const v = params[k];
      return `${k}=${Array.isArray(v) ? v.join(',') : String(v)}`;
    })
    .join('&');
  return createHash('sha1')
    .update(toSign + apiSecret)
    .digest('hex');
}

/**
 * URL unduh aset privat (`authenticated`) yang kedaluwarsa — setara
 * `cloudinary.utils.private_download_url`. Tidak butuh fitur token premium.
 */
export function privateDownloadUrl(opts: {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  publicId: string;
  format: string;
  expiresAt: number;
  now?: number;
}): string {
  const params = {
    expires_at: opts.expiresAt,
    format: opts.format,
    public_id: opts.publicId,
    timestamp: Math.floor((opts.now ?? Date.now()) / 1000),
    type: 'authenticated',
  };
  const signature = signCloudinaryParams(params, opts.apiSecret);
  const qs = new URLSearchParams({
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
    api_key: opts.apiKey,
    signature,
  });
  return `https://api.cloudinary.com/v1_1/${opts.cloudName}/image/download?${qs.toString()}`;
}

/**
 * URL CDN publik dengan transformasi (f_auto/q_auto juga membuang metadata EXIF).
 * `rasterize` (aset SVG): paksa PNG agar SVG mentah – yang bisa memuat skrip – tidak pernah
 * dikirim ke klien.
 */
export function publicImageUrl(opts: {
  cloudName: string;
  publicId: string;
  version?: number | null;
  width?: number;
  rasterize?: boolean;
}): string {
  const t = [
    opts.rasterize ? 'f_png' : 'f_auto',
    'q_auto',
    ...(opts.width ? ['c_limit', `w_${opts.width}`] : []),
  ].join(',');
  const v = opts.version ? `v${opts.version}/` : '';
  return `https://res.cloudinary.com/${opts.cloudName}/image/upload/${t}/${v}${opts.publicId}`;
}
