import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { type Ctx, fakeUpload } from './partner-helpers';

const http = (ctx: Ctx) => request(ctx.app.getHttpServer());

/** Isi saldo pelanggan lewat alur top up sungguhan (buat → bukti → admin setujui). Mengembalikan nominal masuk. */
export async function fundCustomer(
  ctx: Ctx,
  adminToken: string,
  customerToken: string,
  amount: number,
): Promise<number> {
  const t = await http(ctx)
    .post('/api/v1/wallet/topups')
    .set('Authorization', customerToken)
    .set('Idempotency-Key', randomUUID())
    .send({ amount })
    .expect(201);
  const publicId = await fakeUpload(ctx, () =>
    http(ctx)
      .post('/api/v1/uploads/signature')
      .set('Authorization', customerToken)
      .send({ purpose: 'TOPUP_PROOF' }),
  );
  await http(ctx)
    .post(`/api/v1/wallet/topups/${t.body.id as string}/proof`)
    .set('Authorization', customerToken)
    .send({ publicId, senderName: 'Pengguna Uji', senderBank: 'BCA' })
    .expect(200);
  await http(ctx)
    .post(`/api/v1/admin/topups/${t.body.id as string}/approve`)
    .set('Authorization', adminToken)
    .expect(200);
  return t.body.totalAmount as number;
}

export async function balances(
  ctx: Ctx,
  token: string,
): Promise<{ available: number; held: number }> {
  const r = await http(ctx).get('/api/v1/wallet').set('Authorization', token).expect(200);
  return { available: r.body.available as number, held: r.body.held as number };
}
