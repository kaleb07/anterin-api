import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { JwtService } from '@nestjs/jwt';
import { type Socket, io } from 'socket.io-client';
import { authConfig, type AuthConfig } from '@/config/auth.config';
import { JWT_AUDIENCE, JWT_ISSUER } from '@/modules/auth/token.service';

/** Jalankan HTTP server di port acak (dibutuhkan Socket.IO) dan kembalikan base URL. */
export async function listen(app: NestExpressApplication): Promise<string> {
  await app.listen(0, '127.0.0.1');
  const addr = app.getHttpServer().address() as AddressInfo;
  return `http://127.0.0.1:${addr.port}`;
}

/** Access token sah untuk user yang dibuat langsung di DB (tes beban tanpa login berulang). */
export function mintAccessToken(
  app: NestExpressApplication,
  user: { id: string; role: string },
): Promise<string> {
  const cfg = app.get<AuthConfig>(authConfig.KEY);
  return app.get(JwtService, { strict: false }).signAsync(
    { sub: user.id, role: user.role, sid: randomUUID() },
    {
      secret: cfg.accessSecret,
      algorithm: 'HS256',
      expiresIn: cfg.accessTtlSec,
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    },
  );
}

export function connectSocket(base: string, token?: string): Promise<Socket> {
  const socket = io(`${base}/tracking`, {
    auth: token ? { token: token.replace(/^Bearer\s+/, '') } : {},
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => {
      socket.close();
      reject(err);
    });
  });
}

/** Tunggu event berikutnya yang memenuhi predikat. */
export function nextEvent<T = Record<string, unknown>>(
  socket: Socket,
  event: string,
  predicate: (payload: T) => boolean = () => true,
  timeoutMs = 15_000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Event "${event}" tidak diterima dalam ${timeoutMs} ms`));
    }, timeoutMs);
    const handler = (payload: T) => {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    };
    socket.on(event, handler);
  });
}

/** Kumpulkan semua payload sebuah event (untuk memastikan sesuatu TIDAK dikirim). */
export function collect<T = Record<string, unknown>>(socket: Socket, event: string): T[] {
  const items: T[] = [];
  socket.on(event, (p: T) => items.push(p));
  return items;
}

export function emitAck<T = Record<string, unknown>>(
  socket: Socket,
  event: string,
  payload: unknown,
): Promise<T> {
  return socket.timeout(10_000).emitWithAck(event, payload) as Promise<T>;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
