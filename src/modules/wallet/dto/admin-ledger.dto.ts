import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '@/common/dto/pagination.dto';

export const LEDGER_GROUPS = ['TOPUP', 'WITHDRAWAL', 'ORDER', 'ADJUSTMENT'] as const;
export type LedgerGroup = (typeof LEDGER_GROUPS)[number];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class AdminLedgerQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: LEDGER_GROUPS,
    description: 'Tab: Top up / Penarikan / Pesanan / Penyesuaian',
  })
  @IsOptional()
  @IsIn(LEDGER_GROUPS)
  group?: LedgerGroup;

  @ApiPropertyOptional({
    example: '2026-11-01',
    description: 'Tanggal awal (WIB, inklusif). Default 30 hari lalu.',
  })
  @IsOptional()
  @Matches(DATE_RE, { message: 'Format tanggal YYYY-MM-DD.' })
  from?: string;

  @ApiPropertyOptional({
    example: '2026-11-27',
    description: 'Tanggal akhir (WIB, inklusif). Default hari ini.',
  })
  @IsOptional()
  @Matches(DATE_RE, { message: 'Format tanggal YYYY-MM-DD.' })
  to?: string;

  @ApiPropertyOptional({ description: 'Cari kode referensi (TU-…, WD-…)' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  q?: string;
}

export class LedgerLineResponse {
  @ApiProperty({ example: 'Bank admin' }) account!: string;
  @ApiProperty({ example: 'ADMIN_BANK' }) accountType!: string;
  @ApiProperty({ nullable: true, type: String }) userId!: string | null;
  @ApiProperty() debit!: number;
  @ApiProperty() credit!: number;
}

export class LedgerEntryResponse {
  @ApiProperty() id!: string;
  @ApiProperty() type!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ nullable: true, type: String }) referenceCode!: string | null;
  @ApiProperty({ description: 'Total debit (= total kredit)' }) amount!: number;
  @ApiProperty({ type: [LedgerLineResponse] }) lines!: LedgerLineResponse[];
  @ApiProperty() createdAt!: Date;
}

export class ReconciliationResponse {
  @ApiProperty({ description: 'Saldo rekening bank admin menurut ledger' }) adminBank!: number;
  @ApiProperty() userBalances!: {
    total: number;
    available: number;
    held: number;
    byRole: Record<string, number>;
  };
  @ApiProperty() commission!: number;
  @ApiProperty() escrow!: number;
  @ApiProperty({ description: 'Bank − saldo pengguna − komisi − escrow. Harus 0.' })
  difference!: number;
  @ApiProperty({ description: 'Harus 0' }) unbalancedEntries!: number;
  @ApiProperty() entryCount!: number;
  @ApiProperty() balanced!: boolean;
  @ApiProperty() computedAt!: Date;
}
