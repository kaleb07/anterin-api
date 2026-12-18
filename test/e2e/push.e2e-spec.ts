import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { MailCapture } from '../utils/mail-capture';
import { createTestApp } from '../utils/create-test-app';
import { registerAndVerify } from '../utils/auth-helpers';

describe('Push: perangkat & preferensi notifikasi (e2e)', () => {
  let app: NestExpressApplication;
  let mail: MailCapture;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    ({ app, mail } = await createTestApp());
  });

  afterAll(async () => {
    await app?.close();
  });

  async function customer(prefix: string) {
    const { email, login } = await registerAndVerify(http, mail, prefix);
    return { email, token: `Bearer ${login.body.accessToken as string}` };
  }

  const tok = (s: string) => `fcm-token-${s}-${Math.random().toString(36).slice(2, 10)}`;

  describe('perangkat', () => {
    it('daftar token (masked), muncul di daftar sendiri', async () => {
      const { token } = await customer('pushdev');
      const t = tok('a');
      const r = await http()
        .post('/api/v1/push/devices')
        .set('Authorization', token)
        .send({ token: t, platform: 'WEB' })
        .expect(201);
      expect(r.body).toMatchObject({ platform: 'WEB' });
      expect(r.body.token).toBe(`••••${t.slice(-6)}`);
      expect(r.body.token).not.toContain(t); // token penuh tidak pernah dikembalikan

      const list = await http().get('/api/v1/push/devices').set('Authorization', token).expect(200);
      expect(list.body).toHaveLength(1);
      expect(list.body[0].token).toBe(`••••${t.slice(-6)}`);
    });

    it('batas 5 perangkat aktif per user (yang terlama dicabut)', async () => {
      const { token } = await customer('pushlimit');
      for (let i = 0; i < 6; i++) {
        await http()
          .post('/api/v1/push/devices')
          .set('Authorization', token)
          .send({ token: tok(`lim${i}`) })
          .expect(201);
      }
      const list = await http().get('/api/v1/push/devices').set('Authorization', token).expect(200);
      expect(list.body).toHaveLength(5);
    });

    it('token yang sama berpindah ke user yang login', async () => {
      const a = await customer('pushmoveA');
      const b = await customer('pushmoveB');
      const shared = tok('shared');
      await http()
        .post('/api/v1/push/devices')
        .set('Authorization', a.token)
        .send({ token: shared })
        .expect(201);
      await http()
        .post('/api/v1/push/devices')
        .set('Authorization', b.token)
        .send({ token: shared })
        .expect(201);

      const aList = await http()
        .get('/api/v1/push/devices')
        .set('Authorization', a.token)
        .expect(200);
      const bList = await http()
        .get('/api/v1/push/devices')
        .set('Authorization', b.token)
        .expect(200);
      expect(aList.body).toHaveLength(0);
      expect(bList.body).toHaveLength(1);
    });

    it('hapus token saat keluar (idempoten)', async () => {
      const { token } = await customer('pushdel');
      const t = tok('del');
      await http()
        .post('/api/v1/push/devices')
        .set('Authorization', token)
        .send({ token: t })
        .expect(201);
      await http().delete(`/api/v1/push/devices/${t}`).set('Authorization', token).expect(204);
      await http().delete(`/api/v1/push/devices/${t}`).set('Authorization', token).expect(204); // idempoten
      const list = await http().get('/api/v1/push/devices').set('Authorization', token).expect(200);
      expect(list.body).toHaveLength(0);
    });

    it('keluar dari semua perangkat mencabut semua token push', async () => {
      const { token } = await customer('pushlogoutall');
      await http()
        .post('/api/v1/push/devices')
        .set('Authorization', token)
        .send({ token: tok('la1') })
        .expect(201);
      await http()
        .post('/api/v1/push/devices')
        .set('Authorization', token)
        .send({ token: tok('la2') })
        .expect(201);
      await http().post('/api/v1/auth/logout-all').set('Authorization', token).expect(204);
      const list = await http().get('/api/v1/push/devices').set('Authorization', token).expect(200);
      expect(list.body).toHaveLength(0);
    });

    it('butuh autentikasi', async () => {
      await http().get('/api/v1/push/devices').expect(401);
    });
  });

  describe('preferensi', () => {
    it('default semua aktif; ubah tersimpan; validasi menit', async () => {
      const { token } = await customer('pushpref');
      const def = await http()
        .get('/api/v1/me/notification-preferences')
        .set('Authorization', token)
        .expect(200);
      expect(def.body).toEqual({
        orderOffers: true,
        orderStatus: true,
        wallet: true,
        reports: true,
        quietStart: null,
        quietEnd: null,
      });

      const upd = await http()
        .put('/api/v1/me/notification-preferences')
        .set('Authorization', token)
        .send({ orderStatus: false, quietStart: 1320, quietEnd: 360 })
        .expect(200);
      expect(upd.body).toMatchObject({ orderStatus: false, quietStart: 1320, quietEnd: 360 });

      const again = await http()
        .get('/api/v1/me/notification-preferences')
        .set('Authorization', token)
        .expect(200);
      expect(again.body.orderStatus).toBe(false);
      expect(again.body.wallet).toBe(true);

      const bad = await http()
        .put('/api/v1/me/notification-preferences')
        .set('Authorization', token)
        .send({ quietStart: 2000 })
        .expect(400);
      expect(bad.body.code).toBe('VALIDATION_ERROR');
    });
  });
});
