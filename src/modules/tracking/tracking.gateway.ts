import { Inject, Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import { plainToInstance } from 'class-transformer';
import { IsIn, IsNumber, IsOptional, IsString, Max, Min, validate } from 'class-validator';
import type { Namespace, Socket } from 'socket.io';
import type { JobType } from '@/common/events/job-events';
import {
  ACCESS_TOKEN_VERIFIER,
  type AccessTokenVerifier,
} from '@/common/guards/access-token-verifier';
import type { AuthUser } from '@/common/types/auth-user';
import { RealtimeService, jobRoom, userRoom } from '@/infrastructure/realtime/realtime.service';
import { ChatService } from '@/modules/chat/chat.service';
import { type IngestResult, TrackingService } from './tracking.service';

class SubscribeDto {
  @IsIn(['FOOD', 'PARCEL'])
  type!: JobType;

  @IsString()
  id!: string;
}

class ChatSendDto {
  @IsString()
  threadId!: string;

  @IsString()
  body!: string;
}

export class LocationUpdateDto {
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  lat!: number;

  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  lng!: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(360)
  heading?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  speed?: number;

  @IsOptional()
  @IsNumber()
  ts?: number;
}

async function parse<T extends object>(cls: new () => T, body: unknown): Promise<T | null> {
  if (typeof body !== 'object' || body === null) return null;
  const dto = plainToInstance(cls, body);
  const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
  return errors.length ? null : dto;
}

/** Identitas yang dipasang middleware handshake. */
const userOf = (socket: Socket): AuthUser => (socket.data as { user: AuthUser }).user;

/**
 * Socket.IO `/tracking` (task.md Fase 8). Token akses wajib di handshake (`auth.token`).
 * - semua: `subscribe {type, id}` → room `job:<type>:<id>` (hanya pelanggan/warung/kurir pesanan itu)
 * - kurir: `location:update {lat,lng,heading,speed,ts}` (≥4 dtk, lompatan tidak wajar ditolak)
 * - server → room: `location`, `status`, `eta`; server → kurir: `offer`, `offer:closed`, `work-area`,
 *   `job:assigned`, `job:cancelled`, `courier:status`
 */
@WebSocketGateway({ namespace: '/tracking' })
export class TrackingGateway implements OnGatewayInit {
  private readonly logger = new Logger(TrackingGateway.name);

  constructor(
    @Inject(ACCESS_TOKEN_VERIFIER) private readonly verifier: AccessTokenVerifier,
    private readonly realtime: RealtimeService,
    private readonly tracking: TrackingService,
    private readonly chat: ChatService,
  ) {}

  afterInit(ns: Namespace): void {
    this.realtime.bind(ns);
    // Autentikasi sebelum koneksi diterima — tidak ada pesan yang diproses tanpa identitas.
    ns.use((socket, next) => {
      const auth = socket.handshake.auth as { token?: unknown } | undefined;
      const raw =
        (typeof auth?.token === 'string' ? auth.token : undefined) ??
        socket.handshake.headers.authorization;
      const token = raw?.replace(/^Bearer\s+/i, '');
      if (!token) return next(new Error('TOKEN_INVALID'));
      this.verifier
        .verify(token)
        .then((user) => {
          if (!user) return next(new Error('TOKEN_INVALID'));
          (socket.data as { user: AuthUser }).user = user;
          void socket.join(userRoom(user.id));
          next();
        })
        .catch((err: unknown) => {
          this.logger.warn(`Verifikasi token socket gagal: ${String(err)}`);
          next(new Error('TOKEN_INVALID'));
        });
    });
  }

  @SubscribeMessage('subscribe')
  async subscribe(@ConnectedSocket() socket: Socket, @MessageBody() body: unknown) {
    const dto = await parse(SubscribeDto, body);
    if (!dto) return { ok: false, reason: 'INVALID' };
    // Tidak membedakan "tidak ada" dan "bukan milikmu" (anti-IDOR).
    if (!(await this.tracking.canWatch(userOf(socket), dto.type, dto.id))) {
      return { ok: false, reason: 'NOT_FOUND' };
    }
    await socket.join(jobRoom(dto.type, dto.id));
    return { ok: true, ...(await this.tracking.snapshot(dto.type, dto.id)) };
  }

  @SubscribeMessage('unsubscribe')
  async unsubscribe(@ConnectedSocket() socket: Socket, @MessageBody() body: unknown) {
    const dto = await parse(SubscribeDto, body);
    if (!dto) return { ok: false, reason: 'INVALID' };
    await socket.leave(jobRoom(dto.type, dto.id));
    return { ok: true };
  }

  /** Kirim chat lewat socket (sama dengan POST /chats/:id/messages). */
  @SubscribeMessage('chat:send')
  async chatSend(@ConnectedSocket() socket: Socket, @MessageBody() body: unknown) {
    const dto = await parse(ChatSendDto, body);
    if (!dto) return { ok: false, reason: 'INVALID' };
    try {
      return { ok: true, message: await this.chat.send(userOf(socket), dto.threadId, dto.body) };
    } catch (err) {
      const code = (err as { getResponse?: () => { code?: string } }).getResponse?.().code;
      return { ok: false, reason: code ?? 'ERROR' };
    }
  }

  @SubscribeMessage('location:update')
  async location(
    @ConnectedSocket() socket: Socket,
    @MessageBody() body: unknown,
  ): Promise<IngestResult | { ok: false; reason: 'INVALID' | 'FORBIDDEN' }> {
    if (userOf(socket).role !== 'COURIER') return { ok: false, reason: 'FORBIDDEN' };
    const dto = await parse(LocationUpdateDto, body);
    if (!dto) return { ok: false, reason: 'INVALID' };
    return this.tracking.ingest(userOf(socket).id, dto);
  }
}
