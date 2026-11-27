import { Global, Module } from '@nestjs/common';
import { LedgerQueryService } from './ledger-query.service';
import { LedgerService } from './ledger.service';

/** Global: modul mana pun memanggil LedgerService — tidak ada yang menulis saldo sendiri. */
@Global()
@Module({
  providers: [LedgerService, LedgerQueryService],
  exports: [LedgerService, LedgerQueryService],
})
export class LedgerModule {}
