import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { authConfig, type AuthConfig } from '@/config/auth.config';
import { encryptAesGcm, hmacSha256 } from '@/common/utils/crypto';
import { maskEmail } from '@/common/utils/mask';
import type { TemplateVars } from '@/common/utils/template';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { JobPriority, QueueName } from '@/infrastructure/queue/queue.constants';
import type { EmailTemplateKey } from './default-templates';

export interface MailJobData {
  emailLogId: string;
  templateKey: EmailTemplateKey;
  /** AES-GCM dari { to, name, vars } — OTP & email tidak tersimpan polos di Redis. */
  payload: string;
}

export interface MailPayload {
  to: string;
  name?: string;
  vars: TemplateVars;
  /** Email uji (A10 "Kirim email uji"): isi draf yang belum diterbitkan. */
  override?: { subject: string; html: string };
}

export const MAIL_JOB = 'send';

/** Antrekan email transaksional. Pengiriman sebenarnya di MailProcessor (retry eksponensial). */
@Injectable()
export class MailService {
  constructor(
    @InjectQueue(QueueName.MAIL) private readonly queue: Queue<MailJobData>,
    @Inject(authConfig.KEY) private readonly auth: AuthConfig,
    private readonly prisma: PrismaService,
  ) {}

  /** Hash email penerima untuk EmailLog (mencocokkan bounce tanpa menyimpan alamat asli). */
  hashRecipient(email: string): string {
    return hmacSha256(this.auth.encryptionKey, `email:${email.toLowerCase()}`);
  }

  async enqueue(
    templateKey: EmailTemplateKey,
    to: { email: string; name?: string },
    vars: TemplateVars,
    opts: { priority?: 'high' | 'normal'; override?: { subject: string; html: string } } = {},
  ): Promise<void> {
    const email = to.email.toLowerCase();
    const log = await this.prisma.emailLog.create({
      data: { templateKey, toMasked: maskEmail(email), toHash: this.hashRecipient(email) },
      select: { id: true },
    });
    const payload: MailPayload = { to: email, name: to.name, vars, override: opts.override };
    await this.queue.add(
      MAIL_JOB,
      {
        emailLogId: log.id,
        templateKey,
        payload: encryptAesGcm(this.auth.encryptionKey, JSON.stringify(payload)),
      },
      {
        priority: opts.priority === 'high' ? JobPriority.HIGH : JobPriority.NORMAL,
        attempts: 5,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: true,
        removeOnFail: { count: 500 },
      },
    );
  }
}
