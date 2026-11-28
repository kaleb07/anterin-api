import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Optional } from '@nestjs/common';
import { type Job, UnrecoverableError } from 'bullmq';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { authConfig, type AuthConfig } from '@/config/auth.config';
import { brevoConfig, type BrevoConfig } from '@/config/brevo.config';
import { decryptAesGcm } from '@/common/utils/crypto';
import { renderHtml, renderText } from '@/common/utils/template';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { DEFAULT_EMAIL_TEMPLATES } from './default-templates';
import type { MailJobData, MailPayload } from './mail.service';
import {
  EMAIL_TEMPLATE_SOURCE,
  type EmailTemplateSource,
  MAIL_TRANSPORT,
  type MailTransport,
  MailTransportError,
} from './mail.types';

@Processor(QueueName.MAIL, { concurrency: 5 })
export class MailProcessor extends WorkerHost {
  constructor(
    @Optional() @Inject(MAIL_TRANSPORT) private readonly transport: MailTransport | null,
    @Inject(brevoConfig.KEY) private readonly brevo: BrevoConfig,
    @Inject(authConfig.KEY) private readonly auth: AuthConfig,
    private readonly prisma: PrismaService,
    @InjectPinoLogger(MailProcessor.name) private readonly logger: PinoLogger,
    @Optional()
    @Inject(EMAIL_TEMPLATE_SOURCE)
    private readonly templates: EmailTemplateSource | null,
  ) {
    super();
  }

  async process(job: Job<MailJobData>): Promise<void> {
    const { emailLogId, templateKey } = job.data;
    const payload = JSON.parse(
      decryptAesGcm(this.auth.encryptionKey, job.data.payload),
    ) as MailPayload;

    const skip = await this.skipReason(payload.to, emailLogId);
    if (skip) {
      await this.mark(emailLogId, { status: 'SKIPPED', reason: skip });
      return;
    }

    // Prioritas: isi uji (draf) → versi ACTIVE di DB (A10) → default di kode.
    const tpl =
      payload.override ??
      (await this.templates?.resolve(templateKey).catch(() => null)) ??
      DEFAULT_EMAIL_TEMPLATES[templateKey];
    try {
      const { messageId } = await this.transport!.send({
        to: { email: payload.to, name: payload.name },
        subject: renderText(tpl.subject, payload.vars),
        html: renderHtml(tpl.html, payload.vars),
        tags: [templateKey],
      });
      await this.mark(emailLogId, { status: 'SENT', messageId, reason: null });
    } catch (err) {
      if (err instanceof MailTransportError && !err.retryable) {
        throw new UnrecoverableError(err.message);
      }
      throw err;
    }
  }

  @OnWorkerEvent('failed')
  async onFailed(job: Job<MailJobData> | undefined, err: Error): Promise<void> {
    if (!job) return;
    const final = err instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1);
    // Pesan error tidak memuat alamat/isi email.
    this.logger.warn(
      { emailLogId: job.data.emailLogId, attempt: job.attemptsMade, final },
      `Gagal kirim email: ${err.message}`,
    );
    if (final)
      await this.mark(job.data.emailLogId, { status: 'FAILED', reason: err.message.slice(0, 200) });
  }

  private async skipReason(to: string, emailLogId: string): Promise<string | null> {
    if (!this.transport) return 'brevo_disabled';
    const allow = this.brevo.devAllowlist;
    if (allow && allow.size > 0 && !allow.has(to)) return 'not_in_dev_allowlist';
    const log = await this.prisma.emailLog.findUnique({
      where: { id: emailLogId },
      select: { toHash: true },
    });
    if (log) {
      const bounced = await this.prisma.emailLog.count({
        where: { toHash: log.toHash, status: { in: ['BOUNCED', 'SPAM'] } },
      });
      if (bounced > 0) return 'recipient_suppressed';
    }
    return null;
  }

  private async mark(
    id: string,
    data: { status: 'SENT' | 'SKIPPED' | 'FAILED'; messageId?: string; reason?: string | null },
  ): Promise<void> {
    await this.prisma.emailLog.update({ where: { id }, data });
  }
}
