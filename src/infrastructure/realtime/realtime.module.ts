import { Global, Module } from '@nestjs/common';
import { RealtimeService } from './realtime.service';

/** Pengirim event Socket.IO bersama (gateway `/tracking` memasang namespace-nya). */
@Global()
@Module({
  providers: [RealtimeService],
  exports: [RealtimeService],
})
export class RealtimeModule {}
