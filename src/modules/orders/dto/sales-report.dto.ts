import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

export const SALES_PERIODS = ['TODAY', '7D', '30D'] as const;
export type SalesPeriod = (typeof SALES_PERIODS)[number];

export class SalesReportQueryDto {
  @ApiPropertyOptional({
    enum: SALES_PERIODS,
    default: 'TODAY',
    description: 'TODAY = hari ini (WIB); 7D / 30D = 7 / 30 hari terakhir termasuk hari ini',
  })
  @IsOptional()
  @IsIn(SALES_PERIODS)
  period: SalesPeriod = 'TODAY';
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

export class SalesSeriesPointResponse {
  @ApiProperty({ example: '2026-12-01', description: 'Tanggal WIB (tanggal selesai/diantar)' })
  date!: string;
  @ApiProperty() netEarnings!: number;
  @ApiProperty() orders!: number;
}

export class SalesTopItemResponse {
  @ApiProperty() menuItemId!: string;
  @ApiProperty({ description: 'Nama menu pada pesanan terbaru' }) name!: string;
  @ApiProperty({ description: 'Σ qty (baris yang dihapus tidak dihitung)' }) qty!: number;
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
