import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, Matches } from 'class-validator';

export const SALES_PERIODS = ['TODAY', '7D', '30D', 'CUSTOM'] as const;
/** Rentang CUSTOM maksimal (hari, inklusif) – grafik tetap terbaca. */
export const SALES_CUSTOM_MAX_DAYS = 92;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
export type SalesPeriod = (typeof SALES_PERIODS)[number];

export class SalesReportQueryDto {
  @ApiPropertyOptional({
    enum: SALES_PERIODS,
    default: 'TODAY',
    description:
      'TODAY = hari ini (WIB); 7D / 30D = 7 / 30 hari terakhir termasuk hari ini; CUSTOM = ' +
      `from–to (wajib keduanya, maks. ${SALES_CUSTOM_MAX_DAYS} hari, tidak melewati hari ini)`,
  })
  @IsOptional()
  @IsIn(SALES_PERIODS)
  period: SalesPeriod = 'TODAY';

  @ApiPropertyOptional({
    example: '2026-11-01',
    description: 'CUSTOM: tanggal awal WIB (inklusif)',
  })
  @IsOptional()
  @Matches(DATE_KEY, { message: 'Format tanggal YYYY-MM-DD.' })
  from?: string;

  @ApiPropertyOptional({
    example: '2026-11-30',
    description: 'CUSTOM: tanggal akhir WIB (inklusif)',
  })
  @IsOptional()
  @Matches(DATE_KEY, { message: 'Format tanggal YYYY-MM-DD.' })
  to?: string;
}

export class SalesTotalsResponse {
  @ApiProperty({ example: 1_250_000, description: 'Σ (subtotal − diskon menu) pesanan selesai' })
  grossSales!: number;
  @ApiProperty({
    example: 125_000,
    description: 'Komisi platform = penjualan kotor − pendapatan bersih',
  })
  commission!: number;
  @ApiProperty({ example: 1_125_000, description: 'Σ pendapatan warung (merchantEarning)' })
  netEarnings!: number;
  @ApiProperty({ example: 42 }) completedOrders!: number;
  @ApiProperty({
    example: 29_762,
    description: 'round(grossSales / completedOrders), 0 bila kosong',
  })
  averageOrder!: number;
}

export class SalesTopItemResponse {
  @ApiProperty() menuItemId!: string;
  @ApiProperty({ description: 'Nama menu pada pesanan terbaru' }) name!: string;
  @ApiProperty({ description: 'Σ qty (baris yang dihapus tidak dihitung)' }) qty!: number;
}

export class SalesSeriesPointResponse {
  @ApiProperty({ example: '2026-12-01', description: 'Tanggal WIB (tanggal selesai/diantar)' })
  date!: string;
  @ApiProperty() netEarnings!: number;
  @ApiProperty() orders!: number;
  @ApiProperty({
    type: [SalesTopItemResponse],
    description: 'Menu yang dipesan hari itu (maks. 5, urut qty) – rincian grafik',
  })
  items!: SalesTopItemResponse[];
  @ApiProperty({ example: 2, description: 'Jumlah menu lain di luar `items`' })
  otherMenus!: number;
  @ApiProperty({ example: 7, description: 'Σ qty menu lain di luar `items`' })
  otherQty!: number;
}

/** Laporan penjualan warung (M14). Integer rupiah; hanya pesanan DELIVERED, per tanggal selesai WIB. */
export class SalesReportResponse {
  @ApiProperty({ enum: SALES_PERIODS }) period!: SalesPeriod;
  @ApiProperty({ example: '2026-11-25' }) from!: string;
  @ApiProperty({ example: '2026-12-01' }) to!: string;
  @ApiProperty({
    example: 10,
    description: 'Persen komisi untuk label: yang paling sering dalam periode, atau tarif saat ini',
  })
  commissionPct!: number;
  @ApiProperty({ type: SalesTotalsResponse }) totals!: SalesTotalsResponse;
  @ApiProperty({
    type: [SalesSeriesPointResponse],
    description: 'Satu titik per hari dalam periode (hari tanpa penjualan = 0), urut naik',
  })
  series!: SalesSeriesPointResponse[];
  @ApiProperty({ type: [SalesTopItemResponse], description: 'Menu terlaris (maks. 5, urut qty)' })
  topItems!: SalesTopItemResponse[];
}
