import { rmSync } from 'node:fs';
import { deleteBranch } from '../../scripts/neon-branch';
import { CONTAINERS_FILE } from './containers-file';

/**
 * Hapus branch `ci-local-*` yang dibuat globalSetup. Branch dari CI dihapus oleh step
 * workflow (`if: always()`), bukan di sini.
 */
export default async function globalTeardown(): Promise<void> {
  const e2e = globalThis.__E2E__;
  rmSync(CONTAINERS_FILE, { force: true });
  await Promise.all([
    e2e?.redis.stop(),
    e2e?.createdNeonBranch ? deleteBranch(e2e.createdNeonBranch) : undefined,
  ]);
}
