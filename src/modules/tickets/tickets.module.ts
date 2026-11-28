import { Module } from '@nestjs/common';
import { TicketsService } from './tickets.service';

/** Penyimpanan tiket (tanpa ketergantungan domain). Endpoint admin & laporan ada di modul reports. */
@Module({
  providers: [TicketsService],
  exports: [TicketsService],
})
export class TicketsModule {}
