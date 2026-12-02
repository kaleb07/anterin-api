import { HttpStatus } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';

/** Panjang maksimal nama & slug kategori (menu maupun warung). */
export const CATEGORY_NAME_MAX = 40;
export const CATEGORY_SLUG_MAX = 40;
/** Lebar gambar kategori menu dari CDN (px) — ikon/kartu kecil. */
export const CATEGORY_IMAGE_WIDTH = 240;
/** kebab-case: huruf kecil/angka dipisah satu tanda hubung. */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Slug otomatis dari nama kategori warung: huruf kecil, "&" → "dan", aksen dibuang, karakter selain
 * huruf/angka → "-", tanda hubung ganda dirapatkan & dibuang di ujung, maks. 40 karakter.
 * Hasil "" berarti nama tidak menghasilkan slug (mis. hanya simbol) — pemanggil wajib menolak.
 */
export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' dan ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, CATEGORY_SLUG_MAX)
    .replace(/-+$/g, '');
}

/**
 * Urutan baru dari admin harus berisi SEMUA id kategori tepat satu kali (tanpa id asing/ganda).
 * Selain itu 400 VALIDATION_ERROR — mencegah urutan "bolong" saat dua admin menyunting bersamaan.
 */
export function assertCompleteOrder(ids: string[], existingIds: string[]): void {
  const existing = new Set(existingIds);
  const seen = new Set<string>();
  const messages: string[] = [];
  // Nilai input tidak dipantulkan di pesan error (sama seperti ValidationPipe global).
  for (const id of ids) {
    if (seen.has(id)) messages.push('Ada kategori yang ditulis lebih dari sekali.');
    else if (!existing.has(id)) messages.push('Ada kategori yang tidak dikenal.');
    seen.add(id);
  }
  if (existingIds.some((id) => !seen.has(id))) {
    messages.push('Urutan harus memuat semua kategori.');
  }
  if (messages.length) {
    throw new AppException(
      ErrorCode.VALIDATION_ERROR,
      'Data yang dikirim tidak valid.',
      HttpStatus.BAD_REQUEST,
      [{ field: 'ids', messages: [...new Set(messages)] }],
    );
  }
}

export interface CategoryRef {
  id: string;
  name: string;
  sortOrder: number;
}

/** Urutan kategori global: sortOrder, lalu nama (abjad Indonesia, tanpa membedakan huruf besar/kecil). */
export function compareCategories(a: CategoryRef, b: CategoryRef): number {
  return a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'id', { sensitivity: 'base' });
}

/**
 * Kelompokkan menu warung per kategori GLOBAL: hanya kategori yang punya ≥1 menu, urut kategori
 * global (sortOrder → nama), urutan menu di dalam kategori mengikuti urutan input. Kategori nonaktif
 * tetap tampil (menu lama tidak "hilang" saat admin menonaktifkan kategori). Field kategori lain
 * (mis. imageUrl) ikut disalin apa adanya.
 */
export function groupMenuByCategory<T extends { categoryId: string }, C extends CategoryRef>(
  items: T[],
  categories: C[],
): (C & { items: T[] })[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const groups = new Map<string, T[]>();
  for (const item of items) {
    if (!byId.has(item.categoryId)) continue;
    const list = groups.get(item.categoryId) ?? [];
    list.push(item);
    groups.set(item.categoryId, list);
  }
  return [...groups.keys()]
    .map((id) => byId.get(id)!)
    .sort(compareCategories)
    .map((c) => ({ ...c, items: groups.get(c.id)! }));
}

/** 400 MENU_CATEGORY_INVALID — kategori menu tidak ada / nonaktif. */
export function menuCategoryInvalid(message = 'Kategori menu tidak tersedia.'): AppException {
  return new AppException(
    ErrorCode.MENU_CATEGORY_INVALID,
    'Kategori menu tidak valid.',
    HttpStatus.BAD_REQUEST,
    [{ field: 'categoryId', messages: [message] }],
  );
}

/**
 * Kategori yang boleh dipasang ke menu: harus ada & aktif. Pengecualian saat MENGUBAH menu: kategori
 * yang sudah terpasang (`currentCategoryId`) boleh dipertahankan walau kini nonaktif.
 */
export function assertSelectableCategory(
  category: { id: string; isActive: boolean } | null,
  currentCategoryId?: string,
): void {
  if (!category) throw menuCategoryInvalid('Kategori menu tidak ditemukan.');
  if (!category.isActive && category.id !== currentCategoryId) {
    throw menuCategoryInvalid('Kategori menu sedang nonaktif; pilih kategori lain.');
  }
}
