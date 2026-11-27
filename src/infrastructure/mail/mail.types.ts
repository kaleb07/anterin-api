export const MAIL_TRANSPORT = Symbol('MAIL_TRANSPORT');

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
