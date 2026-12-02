import { AppException } from '@/common/exceptions/app.exception';
import {
  SLUG_PATTERN,
  assertCompleteOrder,
  assertSelectableCategory,
  groupMenuByCategory,
  slugify,
} from '../category-rules';

const errorOf = (fn: () => void): AppException | null => {
  try {
    fn();
    return null;
  } catch (e) {
    return e as AppException;
  }
};

describe('slugify', () => {
  it.each([
    ['Mie & bakso', 'mie-dan-bakso'],
    ['Kopi&Minuman', 'kopi-dan-minuman'],
    ['  Sate   & Bakaran!! ', 'sate-dan-bakaran'],
    ['Nasi Goreng (Spesial)', 'nasi-goreng-spesial'],
    ['Café Crème', 'cafe-creme'],
    ['24 Jam', '24-jam'],
  ])('%s → %s', (name, slug) => {
    expect(slugify(name)).toBe(slug);
    expect(slug).toMatch(SLUG_PATTERN);
  });

  it('maks. 40 karakter tanpa tanda hubung di ujung', () => {
    const slug = slugify('Makanan berat khas nusantara dan sekitarnya yang enak');
    expect(slug.length).toBeLessThanOrEqual(40);
    expect(slug).toMatch(SLUG_PATTERN);
  });

  it('nama hanya simbol → "" (pemanggil menolak)', () => {
    expect(slugify('!!!')).toBe('');
  });
});

describe('assertCompleteOrder', () => {
  const all = ['a', 'b', 'c'];

  it('urutan lengkap (permutasi) lolos', () => {
    expect(() => assertCompleteOrder(['c', 'a', 'b'], all)).not.toThrow();
  });

  it.each([
    ['kurang satu', ['a', 'b']],
    ['id ganda', ['a', 'b', 'b', 'c']],
    ['id asing', ['a', 'b', 'c', 'x']],
    ['kosong', []],
  ])('%s → 400 VALIDATION_ERROR', (_label, ids) => {
    const err = errorOf(() => assertCompleteOrder(ids, all));
    expect(err).toBeInstanceOf(AppException);
    expect(err!.code).toBe('VALIDATION_ERROR');
    expect(err!.getStatus()).toBe(400);
    expect((err!.details as { field: string }[])[0].field).toBe('ids');
  });

  it('pesan error tidak memantulkan id input', () => {
    const err = errorOf(() => assertCompleteOrder(['<script>'], all));
    expect(JSON.stringify(err!.details)).not.toContain('<script>');
  });
});

describe('groupMenuByCategory', () => {
  const minuman = { id: 'm', name: 'Minuman', sortOrder: 5 };
  const nasi = { id: 'n', name: 'Nasi', sortOrder: 2 };
  const camilan = { id: 'c', name: 'Camilan', sortOrder: 2 };
  const kosong = { id: 'k', name: 'Kosong', sortOrder: 1 };

  it('hanya kategori berisi menu, urut sortOrder global lalu nama; urutan menu dipertahankan', () => {
    const items = [
      { id: 'i1', categoryId: 'm' },
      { id: 'i2', categoryId: 'n' },
      { id: 'i3', categoryId: 'c' },
      { id: 'i4', categoryId: 'm' },
    ];
    const menu = groupMenuByCategory(items, [minuman, nasi, camilan, kosong]);
    expect(menu.map((c) => c.name)).toEqual(['Camilan', 'Nasi', 'Minuman']);
    expect(menu[2]).toEqual({ ...minuman, items: [items[0], items[3]] });
  });

  it('kategori boleh dikirim berulang (satu per menu) tanpa duplikasi kelompok', () => {
    const items = [
      { id: 'i1', categoryId: 'n' },
      { id: 'i2', categoryId: 'n' },
    ];
    expect(groupMenuByCategory(items, [nasi, nasi])).toEqual([{ ...nasi, items }]);
  });

  it('tanpa menu → []', () => {
    expect(groupMenuByCategory([], [nasi])).toEqual([]);
  });
});

describe('assertSelectableCategory', () => {
  it('kategori aktif lolos', () => {
    expect(() => assertSelectableCategory({ id: 'a', isActive: true })).not.toThrow();
  });

  it('tidak ada → 400 MENU_CATEGORY_INVALID', () => {
    const err = errorOf(() => assertSelectableCategory(null));
    expect(err!.code).toBe('MENU_CATEGORY_INVALID');
    expect(err!.getStatus()).toBe(400);
  });

  it('nonaktif → 400, kecuali kategori yang sudah terpasang dipertahankan', () => {
    expect(errorOf(() => assertSelectableCategory({ id: 'a', isActive: false }))!.code).toBe(
      'MENU_CATEGORY_INVALID',
    );
    expect(errorOf(() => assertSelectableCategory({ id: 'a', isActive: false }, 'b'))!.code).toBe(
      'MENU_CATEGORY_INVALID',
    );
    expect(() => assertSelectableCategory({ id: 'a', isActive: false }, 'a')).not.toThrow();
  });
});
