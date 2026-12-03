import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ListShopsQueryDto } from '../dto/shop.dto';

const parse = async (q: Record<string, unknown>) => {
  const dto = plainToInstance(ListShopsQueryDto, { lat: '-6.89', lng: '107.61', ...q });
  const errors = await validate(dto);
  return { dto, fields: errors.map((e) => e.property) };
};

describe('ListShopsQueryDto – filter Jelajahi', () => {
  it('banyak kategori warung & menu (koma / berulang), duplikat dibuang', async () => {
    const { dto, fields } = await parse({
      categories: 'mie-bakso,kopi,kopi',
      menuCategories: ['c0mnucat0minuman000000005', 'c0mnucat0camilan000000004'],
    });
    expect(fields).toEqual([]);
    expect(dto.categories).toEqual(['mie-bakso', 'kopi']);
    expect(dto.menuCategories).toEqual(['c0mnucat0minuman000000005', 'c0mnucat0camilan000000004']);
  });

  it('rentang bintang 1–5', async () => {
    expect((await parse({ rating: '1' })).dto.rating).toBe(1);
    expect((await parse({ rating: '5' })).fields).toEqual([]);
    expect((await parse({ rating: '0' })).fields).toContain('rating');
    expect((await parse({ rating: '6' })).fields).toContain('rating');
    expect((await parse({ rating: '3.5' })).fields).toContain('rating');
  });

  it('menolak slug/id tidak valid & lebih dari 10 pilihan', async () => {
    expect((await parse({ categories: 'Mie Bakso' })).fields).toContain('categories');
    expect((await parse({ menuCategories: "x';drop" })).fields).toContain('menuCategories');
    const many = Array.from({ length: 11 }, (_, i) => `kat-${i}`).join(',');
    expect((await parse({ categories: many })).fields).toContain('categories');
  });

  it('tanpa filter → semua opsional kosong', async () => {
    const { dto, fields } = await parse({ categories: '', menuCategories: '' });
    expect(fields).toEqual([]);
    expect(dto.categories).toBeUndefined();
    expect(dto.menuCategories).toBeUndefined();
    expect(dto.rating).toBeUndefined();
  });
});
