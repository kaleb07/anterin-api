import { type BestSellerCandidate, rankBestSellers, ratingAverage } from '../best-sellers';

const c = (
  id: string,
  soldCount: number,
  ratingAverage: number | null,
  distanceM: number,
  isRecommended?: boolean,
): BestSellerCandidate => ({ id, soldCount, ratingAverage, distanceM, isRecommended });

const ids = (list: BestSellerCandidate[]) => list.map((x) => x.id);

describe('rankBestSellers ("Pilihan terlaris" 01)', () => {
  it('urut terjual terbanyak → rating warung (null di akhir) → jarak', () => {
    const out = rankBestSellers(
      [
        c('a', 5, 4.0, 300),
        c('b', 12, 3.0, 2000),
        c('c', 5, 4.5, 900),
        c('d', 5, null, 100),
        c('e', 5, 4.5, 500),
      ],
      10,
    );
    expect(ids(out)).toEqual(['b', 'e', 'c', 'a', 'd']);
  });

  it('memotong sesuai limit', () => {
    const out = rankBestSellers([c('a', 1, null, 1), c('b', 3, null, 1), c('c', 2, null, 1)], 2);
    expect(ids(out)).toEqual(['b', 'c']);
  });

  it('cadangan: bila terjual < limit, diisi soldCount 0 — rekomendasi dulu, lalu rating & jarak', () => {
    const out = rankBestSellers(
      [
        c('plain-top-rated', 0, 4.9, 100),
        c('sold', 2, 3.0, 5000),
        c('rec-far', 0, 4.0, 3000, true),
        c('rec-near', 0, 4.0, 200, true),
        c('rec-unrated', 0, null, 50, true),
        c('plain-near', 0, 4.9, 50),
      ],
      5,
    );
    expect(ids(out)).toEqual(['sold', 'rec-near', 'rec-far', 'rec-unrated', 'plain-near']);
    expect(out.slice(1).every((x) => x.soldCount === 0)).toBe(true);
  });

  it('data baru (belum ada penjualan) → tetap terisi dari cadangan', () => {
    const out = rankBestSellers([c('x', 0, null, 900), c('y', 0, 4.2, 1500)], 6);
    expect(ids(out)).toEqual(['y', 'x']);
  });

  it('cadangan warung (tanpa isRecommended) urut rating lalu jarak', () => {
    const out = rankBestSellers(
      [c('s1', 0, null, 100), c('s2', 0, 3.5, 900), c('s3', 0, 3.5, 400)],
      3,
    );
    expect(ids(out)).toEqual(['s3', 's2', 's1']);
  });

  it('tanpa duplikat — versi yang terjual menang', () => {
    const out = rankBestSellers([c('a', 0, 5, 1, true), c('a', 4, 5, 1), c('b', 0, 1, 1)], 6);
    expect(out).toEqual([c('a', 4, 5, 1), c('b', 0, 1, 1)]);
  });

  it('kosong bila tidak ada kandidat; tidak mengubah array masukan', () => {
    expect(rankBestSellers([], 6)).toEqual([]);
    const input = [c('a', 0, null, 2), c('b', 1, null, 1)];
    const copy = [...input];
    rankBestSellers(input, 6);
    expect(input).toEqual(copy);
  });

  it('membawa properti tambahan (generik)', () => {
    const out = rankBestSellers([{ ...c('a', 1, null, 1), row: { name: 'Bakmi' } }], 1);
    expect(out[0].row.name).toBe('Bakmi');
  });
});

describe('ratingAverage', () => {
  it('presisi penuh; null bila belum ada ulasan', () => {
    expect(ratingAverage(14, 3)).toBeCloseTo(4.6667, 4);
    expect(ratingAverage(0, 0)).toBeNull();
  });
});
