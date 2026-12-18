/**
 * Event in-process (EventEmitter2) yang dipancarkan NotificationsService setiap kali sebuah
 * notifikasi in-app dibuat. Modul push mendengarnya, memetakan `type` lewat push-templates, lalu
 * mengantre push (FCM). Dipisah dari modul domain agar push tidak menduplikasi logika penerima:
 * tabel Notification + Socket.IO tetap sumber kebenaran, push hanya pelengkap.
 */
export const PUSH_REQUEST_EVENT = 'push.request';

export interface PushRequestEvent {
  userId: string;
  /** Kunci stabil notifikasi, mis. "order.new" (dipetakan di push-templates). */
  type: string;
  title: string;
  body: string;
  /** Rujukan navigasi (mis. { type: 'FOOD', id, code, status }). */
  data?: Record<string, string | number | null>;
}
