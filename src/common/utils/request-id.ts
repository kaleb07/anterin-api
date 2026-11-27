import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const REQUEST_ID_HEADER = 'x-request-id';

/** Hanya terima request-id dari klien bila formatnya aman (mencegah log injection). */
const SAFE_ID = /^[A-Za-z0-9._-]{8,128}$/;

/**
 * Pakai `x-request-id` dari klien/proxy bila valid, selain itu buat UUID baru.
 * Selalu dipantulkan di header respons agar FE/support bisa melacak error.
 */
export function resolveRequestId(req: IncomingMessage, res: ServerResponse): string {
  const incoming = req.headers[REQUEST_ID_HEADER];
  const id = typeof incoming === 'string' && SAFE_ID.test(incoming) ? incoming : randomUUID();
  if (!res.headersSent) res.setHeader(REQUEST_ID_HEADER, id);
  return id;
}
