import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { JsonNullInterceptor } from '../json-null.interceptor';

function run(body: unknown) {
  const res = { type: jest.fn() };
  const ctx = {
    getType: () => 'http',
    switchToHttp: () => ({ getResponse: () => res }),
  } as unknown as ExecutionContext;
  const next: CallHandler = { handle: () => of(body) };
  return { res, out: lastValueFrom(new JsonNullInterceptor().intercept(ctx, next)) };
}

describe('JsonNullInterceptor', () => {
  it('null/undefined → body JSON "null" (bukan body kosong)', async () => {
    for (const body of [null, undefined]) {
      const t = run(body);
      expect(await t.out).toBe('null');
      expect(t.res.type).toHaveBeenCalledWith('application/json');
    }
  });

  it('nilai lain diteruskan apa adanya', async () => {
    const t = run({ id: 'x' });
    expect(await t.out).toEqual({ id: 'x' });
    expect(t.res.type).not.toHaveBeenCalled();
  });
});
