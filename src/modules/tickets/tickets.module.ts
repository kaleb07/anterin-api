import { Module } from '@nestjs/common';
import { AdminTicketsController } from './tickets.controller';
import { TicketsService } from './tickets.service';

@Module({
  controllers: [AdminTicketsController],
  providers: [TicketsService],
  exports: [TicketsService],
})
export class TicketsModule {}
