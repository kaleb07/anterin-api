import type { Prisma } from '@/infrastructure/prisma/generated/client';
import { toWibDate } from '@/common/utils/wib';

/** Kode transaksi yang tampil ke pengguna: `TU-26110388`, `WD-26110102` (YYMM + nomor urut). */
export async function nextWalletCode(
  tx: Prisma.TransactionClient,
  kind: 'TU' | 'WD',
  at: Date = new Date(),
): Promise<string> {
  const rows =
    kind === 'TU'
      ? await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('topup_code_seq') AS n`
      : await tx.$queryRaw<{ n: bigint }[]>`SELECT nextval('withdrawal_code_seq') AS n`;
  const yymm = toWibDate(at).slice(2, 7).replace('-', '');
  return `${kind}-${yymm}${String(rows[0].n).padStart(4, '0')}`;
}
