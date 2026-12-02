import { privateDownloadUrl, publicImageUrl, signCloudinaryParams } from '../cloudinary-signing';

describe('cloudinary-signing', () => {
  it('cocok dengan contoh resmi dokumentasi Cloudinary', () => {
    // https://cloudinary.com/documentation/authentication_signatures (contoh manual signature)
    const sig = signCloudinaryParams(
      {
        eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop',
        public_id: 'sample_image',
        timestamp: 1315060510,
      },
      'abcd',
    );
    expect(sig).toBe('bfd09f95f331f558cbd1320e67aa8d488770583e');
  });

  it('mengabaikan file/api_key/resource_type/cloud_name & nilai kosong; urutan tidak berpengaruh', () => {
    const a = signCloudinaryParams(
      { timestamp: 1, public_id: 'x', api_key: 'k', file: 'f', folder: '' },
      's',
    );
    const b = signCloudinaryParams({ public_id: 'x', timestamp: 1 }, 's');
    expect(a).toBe(b);
  });

  it('parameter yang diubah FE (mis. type) → signature berbeda', () => {
    const base = {
      timestamp: 1,
      public_id: 'x',
      type: 'authenticated',
      allowed_formats: 'jpg,png',
    };
    expect(signCloudinaryParams(base, 's')).not.toBe(
      signCloudinaryParams({ ...base, type: 'upload' }, 's'),
    );
    expect(signCloudinaryParams(base, 's')).not.toBe(
      signCloudinaryParams({ ...base, allowed_formats: 'jpg,png,svg' }, 's'),
    );
  });

  it('privateDownloadUrl: kedaluwarsa, bertanda tangan, tanpa api secret', () => {
    const url = new URL(
      privateDownloadUrl({
        cloudName: 'demo',
        apiKey: 'key123',
        apiSecret: 'rahasia-api',
        publicId: 'antarin/dev/private/partner_document/u1/abc',
        format: 'jpg',
        expiresAt: 1_800_000_600,
        now: 1_800_000_000_000,
      }),
    );
    expect(url.origin + url.pathname).toBe('https://api.cloudinary.com/v1_1/demo/image/download');
    expect(url.searchParams.get('type')).toBe('authenticated');
    expect(url.searchParams.get('expires_at')).toBe('1800000600');
    expect(url.searchParams.get('signature')).toMatch(/^[0-9a-f]{40}$/);
    expect(url.toString()).not.toContain('rahasia-api');
  });

  it('publicImageUrl memakai f_auto,q_auto (+ lebar opsional)', () => {
    expect(publicImageUrl({ cloudName: 'demo', publicId: 'a/b', version: 12, width: 480 })).toBe(
      'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,c_limit,w_480/v12/a/b',
    );
  });

  it('publicImageUrl rasterize (SVG) memaksa PNG', () => {
    expect(
      publicImageUrl({
        cloudName: 'demo',
        publicId: 'a/ikon',
        version: 3,
        width: 240,
        rasterize: true,
      }),
    ).toBe('https://res.cloudinary.com/demo/image/upload/f_png,q_auto,c_limit,w_240/v3/a/ikon');
  });
});
