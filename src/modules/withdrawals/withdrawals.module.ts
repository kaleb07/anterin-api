import { Module } from '@nestjs/common';
import { BankAccountsModule } from '@/modules/bank-accounts/bank-accounts.module';
import { UploadsModule } from '@/modules/uploads/uploads.module';
import { NotificationsModule } from '@/modules/notifications/notifications.module';
import { UsersModule } from '@/modules/users/users.module';
import { AdminWithdrawalsController, WithdrawalsController } from './withdrawals.controller';
import { WithdrawalsService } from './withdrawals.service';

@Module({
  imports: [BankAccountsModule, UploadsModule, UsersModule, NotificationsModule],
  controllers: [WithdrawalsController, AdminWithdrawalsController],
  providers: [WithdrawalsService],
  exports: [WithdrawalsService],
})
export class WithdrawalsModule {}
