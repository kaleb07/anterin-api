import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser, Roles } from '@/common/decorators';
import type { Paginated } from '@/common/dto/pagination.dto';
import type { AuthUser } from '@/common/types/auth-user';
import { AdminLedgerService } from './admin-ledger.service';
import {
  AdminLedgerQueryDto,
  type LedgerEntryResponse,
  ReconciliationResponse,
} from './dto/admin-ledger.dto';
import {
  type WalletHistoryItem,
  WalletHistoryQueryDto,
  WalletSummaryResponse,
} from './dto/wallet.dto';
import { WalletService } from './wallet.service';

@ApiTags('saldo')
@ApiBearerAuth('access-token')
@Roles('CUSTOMER', 'MERCHANT', 'COURIER')
@Controller('wallet')
export class WalletController {
  constructor(private readonly wallet: WalletService) {}

  @Get()
  @ApiOperation({ summary: 'Saldo (11, M07, K03): tersedia, ditahan, top up & penarikan berjalan' })
  @ApiOkResponse({ type: WalletSummaryResponse })
  summary(@CurrentUser() u: AuthUser): Promise<WalletSummaryResponse> {
    return this.wallet.summary(u.id);
  }

  @Get('history')
  @ApiOperation({ summary: 'Riwayat saldo — filter Masuk/Keluar & Ditahan/Berhasil' })
  history(
    @CurrentUser() u: AuthUser,
    @Query() q: WalletHistoryQueryDto,
  ): Promise<Paginated<WalletHistoryItem>> {
    return this.wallet.history(u.id, q);
  }
}

@ApiTags('admin / keuangan')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin/ledger')
export class AdminLedgerController {
  constructor(private readonly ledger: AdminLedgerService) {}

  @Get('reconciliation')
  @ApiOperation({ summary: 'Rekonsiliasi (A08): bank admin − saldo pengguna − komisi = Rp0' })
  @ApiOkResponse({ type: ReconciliationResponse })
  reconciliation(): Promise<ReconciliationResponse> {
    return this.ledger.reconciliation();
  }

  @Get('entries')
  @ApiOperation({
    summary: 'Daftar jurnal per tab (+ jumlah per tab), rentang tanggal WIB, cari kode',
  })
  entries(
    @Query() q: AdminLedgerQueryDto,
  ): Promise<Paginated<LedgerEntryResponse> & { counts: Record<string, number> }> {
    return this.ledger.entries(q);
  }

  @Get('entries.csv')
  @ApiOperation({ summary: '"Ekspor CSV" (maks. 10.000 jurnal)' })
  @ApiProduces('text/csv')
  async csv(
    @Query() q: AdminLedgerQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const { filename, body } = await this.ledger.csv(q);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    return body;
  }
}
