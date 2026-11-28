import { type ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Rate limit global hanya untuk HTTP. Pesan WebSocket (lokasi kurir tiap 4 dtk) dibatasi sendiri
 * oleh TrackingService — ThrottlerGuard bawaan membaca request HTTP dan gagal di konteks `ws`.
 */
@Injectable()
export class HttpThrottlerGuard extends ThrottlerGuard {
  override canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return Promise.resolve(true);
    return super.canActivate(context);
  }
}
