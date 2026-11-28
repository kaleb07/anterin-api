import { Injectable } from '@nestjs/common';
import type { Namespace } from 'socket.io';
import type { JobType } from '@/common/events/job-events';

export const jobRoom = (type: JobType, id: string) => `job:${type}:${id}`;
export const userRoom = (userId: string) => `user:${userId}`;

/**
 * Pengirim event Socket.IO yang bisa di-inject modul lain (dispatch, tracking) tanpa
 * bergantung ke gateway. Gateway memasang namespace `/tracking` saat inisialisasi.
 */
@Injectable()
export class RealtimeService {
  private ns: Namespace | null = null;

  bind(ns: Namespace): void {
    this.ns = ns;
  }

  toUser(userId: string, event: string, payload: unknown): void {
    this.ns?.to(userRoom(userId)).emit(event, payload);
  }

  toJob(type: JobType, id: string, event: string, payload: unknown): void {
    this.ns?.to(jobRoom(type, id)).emit(event, payload);
  }
}
