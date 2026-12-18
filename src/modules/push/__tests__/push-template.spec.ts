import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { AppConfig } from '@/config/app.config';
import type { FirebaseService } from '@/infrastructure/firebase/firebase.service';
import type { PushDevicesService } from '../push-devices.service';
import { PUSH_RULES } from '../push-templates';
import { PUSH_TEMPLATE_CATALOG, missingPushTemplates } from '../push-template-catalog';
import { PushService } from '../push.service';
import type { PushJobData, PushTemplateSource } from '../push.types';

function svc(tpl: { title: string; body: string } | null | Error, messaging?: unknown) {
  const templates: PushTemplateSource = {
    resolvePush: jest.fn(() => (tpl instanceof Error ? Promise.reject(tpl) : Promise.resolve(tpl))),
  };
  const send = jest.fn().mockResolvedValue({ successCount: 1, failureCount: 0, responses: [] });
  const s = new PushService(
    { add: jest.fn() } as unknown as Queue<PushJobData>,
    { webUrl: 'https://app.test' } as AppConfig,
    { set: jest.fn() } as unknown as Redis,
    { messaging: messaging ?? { sendEachForMulticast: send } } as unknown as FirebaseService,
    {
      activeTokens: jest.fn().mockResolvedValue(['t1']),
      revokeTokens: jest.fn(),
    } as unknown as PushDevicesService,
    templates,
  );
  return { s, send, templates };
}

const payload = {
  type: 'offer.new',
  title: 'Ada order baru!',
  body: 'Pesanan makanan ANT-1 • Rp12.000.',
  data: { code: 'ANT-1', jobType: 'FOOD', id: 'j1' },
  vars: { layanan: 'Pesanan makanan', pendapatan: 'Rp12.000' },
};

describe('katalog template push', () => {
  it('setiap type yang di-push punya template (termasuk tawaran kurir)', () => {
    expect(missingPushTemplates()).toEqual([]);
    expect(PUSH_TEMPLATE_CATALOG['offer.new']?.variables).toEqual(
      expect.arrayContaining(['title', 'body', 'code', 'layanan', 'pendapatan']),
    );
    expect(Object.keys(PUSH_TEMPLATE_CATALOG).length).toBe(Object.keys(PUSH_RULES).length);
  });

  it('contoh pratinjau hanya memakai variabel yang terdaftar', () => {
    for (const [type, m] of Object.entries(PUSH_TEMPLATE_CATALOG)) {
      for (const k of Object.keys(m.sample))
        expect([type, m.variables]).toEqual([type, expect.arrayContaining([k])]);
    }
  });
});

describe('PushService.applyTemplate', () => {
  it('render variabel bawaan, data & vars (vars tidak ikut dikirim)', async () => {
    const { s } = svc({ title: '🔔 {{layanan}} {{code}}', body: '{{body}} Dapat {{pendapatan}}' });
    const out = await s.applyTemplate(payload);
    expect(out.title).toBe('🔔 Pesanan makanan ANT-1');
    expect(out.body).toBe('Pesanan makanan ANT-1 • Rp12.000. Dapat Rp12.000');
    const msg = s.buildMessage(out);
    expect(msg.data).not.toHaveProperty('layanan');
    expect(msg.data).not.toHaveProperty('pendapatan');
  });

  it('template bawaan {{title}}/{{body}} → teks sama persis', async () => {
    const { s } = svc({ title: '{{title}}', body: '{{body}}' });
    expect(await s.applyTemplate(payload)).toMatchObject({
      title: payload.title,
      body: payload.body,
    });
  });

  it('hasil kosong / tanpa template / galat → teks bawaan', async () => {
    for (const tpl of [{ title: '{{tidakada}}', body: '  ' }, null, new Error('db down')]) {
      const { s } = svc(tpl);
      expect(await s.applyTemplate(payload)).toMatchObject({
        title: payload.title,
        body: payload.body,
      });
    }
  });

  it('push senyap tidak memakai template', async () => {
    const { s, templates } = svc({ title: 'x', body: 'y' });
    const silent = { type: 'offer.closed', title: '', body: '', silent: true };
    expect(await s.applyTemplate(silent)).toBe(silent);
    expect(templates.resolvePush).not.toHaveBeenCalled();
  });

  it('dipakai saat kirim (deliver)', async () => {
    const { s, send } = svc({ title: 'Order {{code}}', body: '{{body}}' });
    await s.deliver({ userIds: ['u1'], payload });
    expect(send.mock.calls[0][0].data).toMatchObject({ title: 'Order ANT-1' });
  });
});
