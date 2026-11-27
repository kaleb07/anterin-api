import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createTestApp } from '../utils/create-test-app';

describe('Fondasi (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    ({ app } = await createTestApp());
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('GET /health', () => {
    it('200 dengan database, postgis & redis up', async () => {
      const res = await request(app.getHttpServer()).get('/health').expect(200);
      expect(res.body).toMatchObject({
        status: 'ok',
        info: {
          database: { status: 'up' },
          postgis: { status: 'up' },
          redis: { status: 'up' },
        },
      });
    });

    it('tidak berada di bawah prefix /api/v1', async () => {
      await request(app.getHttpServer()).get('/api/v1/health').expect(404);
    });
  });

  describe('format error', () => {
    it('404 route tak dikenal → { code, message, details }', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/tidak-ada').expect(404);
      expect(res.body).toEqual({ code: 'NOT_FOUND', message: expect.any(String), details: null });
    });

    it('JSON rusak → 400 BAD_REQUEST tanpa membocorkan pesan parser', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/apa-saja')
        .set('Content-Type', 'application/json')
        .send('{"rusak":')
        .expect(400);
      expect(res.body).toEqual({ code: 'BAD_REQUEST', message: expect.any(String), details: null });
      expect(JSON.stringify(res.body)).not.toMatch(/Unexpected|JSON|position/i);
    });
  });

  describe('request id', () => {
    it('membuat x-request-id bila tidak dikirim', async () => {
      const res = await request(app.getHttpServer()).get('/health');
      expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('memantulkan x-request-id yang valid', async () => {
      const res = await request(app.getHttpServer())
        .get('/health')
        .set('x-request-id', 'req-abc-12345');
      expect(res.headers['x-request-id']).toBe('req-abc-12345');
    });

    it('mengganti x-request-id yang tidak aman', async () => {
      const res = await request(app.getHttpServer())
        .get('/health')
        .set('x-request-id', 'bad id <script>');
      expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    });
  });

  describe('keamanan HTTP', () => {
    it('header helmet terpasang & x-powered-by hilang', async () => {
      const res = await request(app.getHttpServer()).get('/health');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('CORS mengizinkan origin FE di whitelist (dengan credentials)', async () => {
      const res = await request(app.getHttpServer())
        .options('/api/v1/apa-saja')
        .set('Origin', 'http://localhost:5173')
        .set('Access-Control-Request-Method', 'POST');
      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
      expect(res.headers['access-control-allow-credentials']).toBe('true');
    });

    it('CORS menolak origin di luar whitelist', async () => {
      const res = await request(app.getHttpServer())
        .options('/api/v1/apa-saja')
        .set('Origin', 'https://jahat.example')
        .set('Access-Control-Request-Method', 'POST');
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });
  });

  describe('Swagger', () => {
    it('dokumen OpenAPI tersedia di /docs/json (non-prod)', async () => {
      const res = await request(app.getHttpServer()).get('/docs/json').expect(200);
      expect(res.body.openapi).toMatch(/^3\./);
      expect(res.body.info.title).toBe('Antarin API');
    });
  });
});
