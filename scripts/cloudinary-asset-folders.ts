/**
 * Pindahkan aset Antarin di Cloudinary ke folder Media Library per modul:
 * `antarin/<env>/<modul>/<purpose>` (lihat `purposeFolder`).
 *
 * Akun memakai dynamic folder mode: folder ditentukan `asset_folder`, bukan path public_id. Upload
 * lama tidak mengirim `asset_folder` sehingga tampil di Home. Script ini hanya mengubah
 * `asset_folder` — public_id & URL TIDAK berubah, jadi gambar di aplikasi tetap tampil.
 *
 * Idempoten (aset yang sudah di folder yang benar dilewati). Kredensial dari `.env`.
 *   npx tsx scripts/cloudinary-asset-folders.ts          # dry run: tampilkan rencana
 *   npx tsx scripts/cloudinary-asset-folders.ts --apply  # jalankan
 *
 * Admin API dibatasi ±500 permintaan/jam (1 per aset yang dipindah + 1 per 500 aset untuk daftar).
 */
import { existsSync } from 'node:fs';
import { UploadPurpose } from '../src/infrastructure/prisma/generated/enums';
import { purposeFolder } from '../src/modules/uploads/upload-purposes';

if (existsSync('.env')) process.loadEnvFile('.env');

const {
  CLOUDINARY_CLOUD_NAME: cloud,
  CLOUDINARY_API_KEY: key,
  CLOUDINARY_API_SECRET: secret,
} = process.env;
if (!cloud || !key || !secret) {
  throw new Error(
    'CLOUDINARY_CLOUD_NAME / CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET belum diisi.',
  );
}
const apply = process.argv.includes('--apply');
const base = `https://api.cloudinary.com/v1_1/${cloud}`;
const headers = { Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}` };
const PURPOSES = Object.values(UploadPurpose);

interface Resource {
  public_id: string;
  asset_folder?: string;
}

/**
 * Folder tujuan dari public_id, format lama (`antarin/<env>/<public|private>/<purpose>/…`) maupun
 * baru (`antarin/<env>/<modul>/<purpose>/…`). null = bukan aset upload Antarin (dibiarkan).
 */
export function targetFolder(publicId: string): string | null {
  const [app, env, ...rest] = publicId.split('/');
  if (app !== 'antarin' || !env) return null;
  const purpose = PURPOSES.find((p) => rest.slice(0, 2).includes(p.toLowerCase()));
  return purpose ? purposeFolder(`antarin/${env}`, purpose) : null;
}

async function list(type: string): Promise<Resource[]> {
  const out: Resource[] = [];
  let cursor: string | undefined;
  do {
    const qs = new URLSearchParams({ prefix: 'antarin/', max_results: '500' });
    if (cursor) qs.set('next_cursor', cursor);
    const res = await fetch(`${base}/resources/image/${type}?${qs.toString()}`, { headers });
    if (!res.ok) throw new Error(`Daftar aset ${type} gagal: HTTP ${res.status}`);
    const body = (await res.json()) as { resources: Resource[]; next_cursor?: string };
    out.push(...body.resources);
    cursor = body.next_cursor;
  } while (cursor);
  return out;
}

async function move(type: string, publicId: string, folder: string): Promise<void> {
  const path = publicId.split('/').map(encodeURIComponent).join('/');
  const res = await fetch(`${base}/resources/image/${type}/${path}`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ asset_folder: folder }),
  });
  if (!res.ok) throw new Error(`Pindah ${publicId} gagal: HTTP ${res.status} ${await res.text()}`);
}

async function main(): Promise<void> {
  let moved = 0;
  let skipped = 0;
  for (const type of ['upload', 'authenticated']) {
    for (const r of await list(type)) {
      const folder = targetFolder(r.public_id);
      if (!folder || r.asset_folder === folder) {
        skipped++;
        continue;
      }
      console.log(
        `${apply ? 'pindah' : 'rencana'}: ${r.public_id}  ${r.asset_folder || '(Home)'} → ${folder}`,
      );
      if (apply) await move(type, r.public_id, folder);
      moved++;
    }
  }
  console.log(
    `${apply ? 'Dipindah' : 'Akan dipindah'}: ${moved}, dilewati: ${skipped}.` +
      (apply || !moved ? '' : ' Jalankan lagi dengan --apply.'),
  );
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
