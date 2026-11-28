import { Injectable, type OnModuleInit } from '@nestjs/common';
import { type Paginated, paginate } from '@/common/dto/pagination.dto';
import type {
  OrderStatus,
  ParcelStatus,
  WithdrawalStatus,
} from '@/infrastructure/prisma/generated/enums';
import { LedgerQueryService, type UserLedgerRow } from '@/modules/ledger/ledger-query.service';
import { LedgerService } from '@/modules/ledger/ledger.service';
import { CANCELLED_STATUSES } from '@/modules/orders/order-state-machine';
import { OrdersQueryService } from '@/modules/orders/orders-query.service';
import { PARCEL_CANCELLED } from '@/modules/parcels/parcel-rules';
import { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
import { OPEN_TOPUP, TopupsService } from '@/modules/topups/topups.service';
import { AccountDeletionRegistry } from '@/modules/users/account-deletion.registry';
import { WithdrawalsService } from '@/modules/withdrawals/withdrawals.service';
import type {
  HistoryStatus,
  WalletHistoryItem,
  WalletHistoryQueryDto,
  WalletSummaryResponse,
} from './dto/wallet.dto';

const STATUS_LABEL: Record<HistoryStatus, string> = {
  SUCCESS: 'Berhasil',
  HELD: 'Ditahan',
  COMPLETED: 'Selesai',
  RETURNED: 'Dikembalikan',
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Layar Saldo (11, M07, K03): ringkasan & riwayat — semua angka dibaca dari ledger. */
@Injectable()
export class WalletService implements OnModuleInit {
  constructor(
    private readonly ledger: LedgerService,
    private readonly ledgerQuery: LedgerQueryService,
    private readonly topups: TopupsService,
    private readonly withdrawals: WithdrawalsService,
    private readonly orders: OrdersQueryService,
    private readonly parcels: ParcelsQueryService,
    private readonly deletion: AccountDeletionRegistry,
  ) {}

  onModuleInit(): void {
    // 12j: akun hanya bisa dihapus bila saldo Rp0 & tidak ada top up/penarikan yang berjalan.
    this.deletion.registerCheck('wallet', async (userId) => {
      const [{ available, held }, openTopups] = await Promise.all([
        this.ledger.balances(userId),
        this.topups.countAwaitingReview(userId),
      ]);
      if (available > 0)
        return `Saldo masih Rp${available.toLocaleString('id-ID')}. Tarik saldo terlebih dahulu.`;
      if (held > 0)
        return 'Masih ada dana ditahan (penarikan, pesanan, atau kiriman sedang berjalan).';
      if (openTopups > 0) return 'Masih ada top up yang sedang diverifikasi admin.';
      return null;
    });
  }

  async summary(userId: string): Promise<WalletSummaryResponse> {
    const [balances, openTopups, openWithdrawals] = await Promise.all([
      this.ledger.balances(userId),
      this.topups.listMine(userId, OPEN_TOPUP),
      this.withdrawals.listMine(userId, ['REQUESTED']),
    ]);
    return { ...balances, openTopups, openWithdrawals };
  }

  async history(userId: string, q: WalletHistoryQueryDto): Promise<Paginated<WalletHistoryItem>> {
    // Filter Ditahan/Berhasil butuh daftar penahanan yang masih berjalan (penarikan & pesanan).
    const heldIds = q.status
      ? [
          ...(await this.withdrawals.requestedIds(userId)),
          ...(await this.orders.activeIdsForCustomer(userId)),
          ...(await this.parcels.activeIdsForSender(userId)),
        ]
      : [];
    const { rows, total } = await this.ledgerQuery.userAvailableHistory(userId, {
      direction: q.direction,
      since: new Date(Date.now() - q.days * DAY_MS),
      held: q.status
        ? { referenceIds: heldIds, mode: q.status === 'HELD' ? 'only' : 'exclude' }
        : undefined,
      skip: (q.page - 1) * q.limit,
      take: q.limit,
    });
    const refs = (type: string) =>
      rows.filter((r) => r.type === type && r.referenceId).map((r) => r.referenceId as string);
    const [withdrawals, orders, parcels] = await Promise.all([
      this.withdrawals.statusesByIds(refs('WITHDRAWAL_REQUESTED')),
      this.orders.statusesByIds(refs('ORDER_HOLD')),
      this.parcels.statusesByIds(refs('PARCEL_HOLD')),
    ]);
    return paginate(
      rows.map((r) => this.toItem(r, withdrawals, orders, parcels)),
      total,
      { page: q.page, limit: q.limit },
    );
  }

  private toItem(
    r: UserLedgerRow,
    withdrawals: Map<string, WithdrawalStatus>,
    orders: Map<string, OrderStatus>,
    parcels: Map<string, ParcelStatus>,
  ): WalletHistoryItem {
    let status: HistoryStatus = 'SUCCESS';
    if (r.type === 'WITHDRAWAL_REQUESTED' && r.referenceId) {
      const w = withdrawals.get(r.referenceId);
      status = w === 'COMPLETED' ? 'COMPLETED' : w === 'REJECTED' ? 'RETURNED' : 'HELD';
    } else if (r.type === 'ORDER_HOLD' && r.referenceId) {
      const o = orders.get(r.referenceId);
      status =
        o === 'DELIVERED'
          ? 'COMPLETED'
          : o && (CANCELLED_STATUSES as readonly string[]).includes(o)
            ? 'RETURNED'
            : 'HELD';
    } else if (r.type === 'PARCEL_HOLD' && r.referenceId) {
      const p = parcels.get(r.referenceId);
      status =
        p === 'DELIVERED'
          ? 'COMPLETED'
          : p && (PARCEL_CANCELLED as readonly string[]).includes(p)
            ? 'RETURNED'
            : 'HELD';
    }
    return {
      id: r.lineId,
      title: r.description,
      referenceCode: r.referenceCode,
      amount: r.amount,
      direction: r.amount >= 0 ? 'IN' : 'OUT',
      status,
      statusLabel: STATUS_LABEL[status],
      createdAt: r.createdAt,
    };
  }
}
