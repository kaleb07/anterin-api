import { AppException } from '@/common/exceptions/app.exception';
import type { MailService } from '@/infrastructure/mail/mail.service';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { AuditService } from '@/modules/audit/audit.service';
import type { UsersService } from '@/modules/users/users.service';
import { TemplatesService } from '../templates.service';

const pushTpl = {
  id: 'tp1',
  kind: 'PUSH',
  key: 'push.order.new',
  title: 'Merchant – pesanan baru',
  description: null,
  variables: ['title', 'body', 'code'],
  activeVersion: 1,
  updatedById: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};
const v1 = {
  id: 'v1',
  templateId: 'tp1',
  version: 1,
  subject: '{{title}}',
  html: '{{body}}',
  createdById: null,
  createdAt: new Date(),
  publishedAt: new Date(),
  publishedById: null,
};

function setup(tpl: Record<string, unknown> | null = pushTpl) {
  const prisma = {
    template: {
      findUnique: jest.fn().mockResolvedValue(tpl && { ...tpl, versions: [v1] }),
      update: jest.fn(),
    },
    templateVersion: {
      findUnique: jest.fn().mockResolvedValue(v1),
      create: jest.fn(),
      update: jest.fn(),
    },
  };
  Object.assign(prisma, {
    $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
  });
  const svc = new TemplatesService(
    prisma as unknown as PrismaService,
    { record: jest.fn() } as unknown as AuditService,
    {} as MailService,
    { findById: jest.fn() } as unknown as UsersService,
  );
  return { svc, prisma };
}

async function fieldOf(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(AppException);
    return ((e as AppException).details as { field: string; messages: string[] }[])[0];
  }
  throw new Error('seharusnya gagal');
}

describe('TemplatesService – template push (A10)', () => {
  it('resolvePush: versi aktif {title, body} dengan cache', async () => {
    const { svc, prisma } = setup();
    expect(await svc.resolvePush('order.new')).toEqual({ title: '{{title}}', body: '{{body}}' });
    await svc.resolvePush('order.new');
    expect(prisma.template.findUnique).toHaveBeenCalledTimes(1);
  });

  it('resolvePush: bukan template PUSH → null', async () => {
    const { svc } = setup({ ...pushTpl, kind: 'EMAIL' });
    expect(await svc.resolvePush('order.new')).toBeNull();
  });

  it('pratinjau: teks biasa dengan contoh per jenis (tanpa escape HTML)', async () => {
    const { svc } = setup();
    const r = await svc.preview('tp1', {
      subject: '{{title}} <{{code}}>',
      html: '{{body}} & beres',
    });
    expect(r.subject).toBe('Pesanan baru <ANT-4821>');
    expect(r.html).toBe('ANT-4821 · 3 item — terima dalam 5 menit. & beres');
  });

  it.each([
    [{ subject: '', html: '{{body}}' }, 'subject'],
    [{ subject: '{{title}}', html: '   ' }, 'html'],
    [{ subject: '{{nama}}', html: '{{body}}' }, 'subject'],
    [{ subject: '{{title}}', html: '{{alamat}}' }, 'html'],
    [{ subject: 'x'.repeat(151), html: '{{body}}' }, 'subject'],
    [{ subject: '{{title}}', html: 'x'.repeat(501) }, 'html'],
  ])('simpan draf menolak %j → field %s', async (dto, field) => {
    const { svc } = setup();
    expect((await fieldOf(svc.saveDraft('a1', 'tp1', dto))).field).toBe(field);
  });

  it('simpan draf: teks disimpan apa adanya (bukan HTML tersanitasi)', async () => {
    const { svc, prisma } = setup();
    await svc
      .saveDraft('a1', 'tp1', { subject: '🔔 {{title}}', html: '{{body}}\n<b>Cepat!</b>' })
      .catch(
        () => undefined, // detail() setelah simpan memakai mock minimal
      );
    expect(prisma.templateVersion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ subject: '🔔 {{title}}', html: '{{body}}\n<b>Cepat!</b>' }),
    });
  });
});
