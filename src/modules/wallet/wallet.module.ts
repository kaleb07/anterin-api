import { Module } from '@nestjs/common';
import { OrdersModule } from '@/modules/orders/orders.module';
import { TopupsModule } from '@/modules/topups/topups.module';
import { UsersModule } from '@/modules/users/users.module';
import { WithdrawalsModule } from '@/modules/withdrawals/withdrawals.module';
import { AdminLedgerService } from './admin-ledger.service';
import { AdminLedgerController, WalletController } from './wallet.controller';
import { WalletService } from './wallet.service';

@Module({
  imports: [TopupsModule, WithdrawalsModule, UsersModule, OrdersModule],
  controllers: [WalletController, AdminLedgerController],
  providers: [WalletService, AdminLedgerService],
})
export class WalletModule {}
