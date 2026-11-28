export const MAIL_TRANSPORT = Symbol('MAIL_TRANSPORT');

/** Sumber isi template email (modul Template, Fase 10). Tidak ada → default di kode. */
export const EMAIL_TEMPLATE_SOURCE = Symbol('EMAIL_TEMPLATE_SOURCE');

export interface EmailTemplateSource {
  /** Versi ACTIVE dari DB, atau null bila belum ada (pakai default). */
  resolve(key: string): Promise<{ subject: string; html: string } | null>;
}

export interface OutgoingMail {
  to: { email: string; name?: string };
  subject: string;
  html: string;
  /** Tag Brevo untuk filter statistik/webhook (mis. key template). */
  tags?: string[];
}

/** Pengirim email. `null` = integrasi nonaktif (email dicatat SKIPPED). */
export interface MailTransport {
  send(mail: OutgoingMail): Promise<{ messageId: string }>;
}

/** Error pengiriman; `retryable=false` → job tidak diulang (mis. 400 dari Brevo). */
export class MailTransportError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'MailTransportError';
  }
}
