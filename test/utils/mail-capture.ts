import type { MailTransport, OutgoingMail } from '@/infrastructure/mail/mail.types';

/** Pengganti Brevo di e2e: menyimpan email yang "terkirim" agar test bisa membaca OTP. */
export class MailCapture implements MailTransport {
  readonly sent: OutgoingMail[] = [];

  send(mail: OutgoingMail): Promise<{ messageId: string }> {
    this.sent.push(mail);
    return Promise.resolve({ messageId: `test-${this.sent.length}` });
  }

  /** Tunggu email ke `to` (opsional tag template) yang masuk setelah `sinceIndex`. */
  async waitFor(
    to: string,
    template?: string,
    sinceIndex = 0,
    timeoutMs = 15_000,
  ): Promise<OutgoingMail> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.sent
        .slice(sinceIndex)
        .reverse()
        .find((m) => m.to.email === to.toLowerCase() && (!template || m.tags?.includes(template)));
      if (found) return found;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Email ke ${to} (${template ?? '*'}) tidak diterima dalam ${timeoutMs} ms`);
  }

  /** Ambil OTP 6 digit terbaru untuk alamat tersebut. */
  async otpFor(to: string, template: string): Promise<string> {
    const since = 0;
    const mail = await this.waitFor(to, template, since);
    const match = /letter-spacing:8px;font-weight:700">(\d{6})</.exec(mail.html);
    if (!match) throw new Error('OTP tidak ditemukan di email');
    return match[1];
  }

  count(to: string, template?: string): number {
    return this.sent.filter((m) => m.to.email === to && (!template || m.tags?.includes(template)))
      .length;
  }
}
