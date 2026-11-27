/** Ongkir — fungsi murni, integer rupiah. Tarif dari Pengaturan (atau tarif area di Fase 10b). */

export interface FoodTariff {
  /** Tarif dasar, mencakup `baseKm` pertama. */
  baseFee: number;
  baseKm: number;
  /** Per km (dibulatkan ke atas) setelah `baseKm`. */
  perKm: number;
}

export interface ParcelTariff {
  small: number;
  medium: number;
  large: number;
  /** Berat yang termasuk tarif dasar (kg). */
  freeKg: number;
  /** Per kg (dibulatkan ke atas) di atas `freeKg`. */
  perKgAbove: number;
}

export type ParcelSize = 'SMALL' | 'MEDIUM' | 'LARGE';

/**
 * Ongkir makanan dari jarak rute (meter, Routes API TWO_WHEELER).
 * Default desain: Rp5.000 untuk 1 km pertama + Rp1.000 per km berikutnya
 * (0,6 km → 5.000; 1,2 km → 6.000; 2,1 km → 7.000).
 */
export function foodDeliveryFee(distanceMeters: number, t: FoodTariff): number {
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0) throw new Error('Jarak tidak valid');
  const extraMeters = Math.max(0, Math.round(distanceMeters) - t.baseKm * 1000);
  return t.baseFee + t.perKm * Math.ceil(extraMeters / 1000);
}

/** Ongkir barang: tarif ukuran + Rp1.000/kg di atas 3 kg (berat dalam gram, dibulatkan ke atas per kg). */
export function parcelDeliveryFee(size: ParcelSize, weightGrams: number, t: ParcelTariff): number {
  if (!Number.isInteger(weightGrams) || weightGrams <= 0) throw new Error('Berat tidak valid');
  const base = { SMALL: t.small, MEDIUM: t.medium, LARGE: t.large }[size];
  const extraGrams = Math.max(0, weightGrams - t.freeKg * 1000);
  return base + t.perKgAbove * Math.ceil(extraGrams / 1000);
}
