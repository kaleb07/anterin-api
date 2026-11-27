import { Inject, Injectable } from '@nestjs/common';
import { brevoConfig, type BrevoConfig } from '@/config/brevo.config';
import { type MailTransport, MailTransportError, type OutgoingMail } from './mail.types';

const TIMEOUT_MS = 10_000;

/**
 * Brevo Transactional Email API (`POST /v3/smtp/email`). Konten dari modul Template
 * dikirim sebagai `htmlContent` + `subject` (bukan template Brevo).
 * API key hanya dikirim di header `api-key` dan tidak pernah dicatat.
 */
@Injectable()
export class BrevoClient implements MailTransport {
  constructor(@Inject(brevoConfig.KEY) private readonly cfg: BrevoConfig) {}

  async send(mail: OutgoingMail): Promise<{ messageId: string }> {
    let res: Response;
    try {
      res = await fetch(this.cfg.apiUrl, {
        method: 'POST',
        headers: {
          'api-key': this.cfg.apiKey,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          sender: this.cfg.sender,
          to: [mail.to],
          subject: mail.subject,
          htmlContent: mail.html,
          tags: mail.tags,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      // Jaringan / timeout → coba lagi.
      throw new MailTransportError(`Brevo tidak dapat dihubungi: ${(err as Error).name}`, true);
    }

    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { code?: string };
      // 429 & 5xx sementara → retry; 4xx lain (payload/akun salah) → jangan diulang.
      const retryable = res.status === 429 || res.status >= 500;
      throw new MailTransportError(
        `Brevo menolak (${res.status}${body.code ? ` ${body.code}` : ''})`,
        retryable,
        res.status,
      );
    }
    const body = (await res.json()) as { messageId?: string };
    return { messageId: body.messageId ?? '' };
  }
}
