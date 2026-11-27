/**
 * Buat / hapus branch Neon sementara (`ci-*`) untuk e2e & uji migrasi.
 *
 *   tsx scripts/neon-branch.ts create ci-123-1   # parent default: dev
 *   tsx scripts/neon-branch.ts delete ci-123-1
 *
 * Env: NEON_API_KEY, NEON_PROJECT_ID (wajib); NEON_PARENT_BRANCH (default `dev`),
 *      NEON_DATABASE (default `neondb`), NEON_ROLE (default `neondb_owner`).
 * Di GitHub Actions, connection string ditulis ke $GITHUB_OUTPUT setelah di-mask —
 * tidak pernah dicetak ke log.
 */
import { appendFileSync } from 'node:fs';

const API = 'https://console.neon.tech/api/v2';

interface NeonBranch {
  id: string;
  name: string;
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} wajib diisi`);
  return v;
}

async function neon<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${requireEnv('NEON_API_KEY')}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...init.headers,
    },
  });
  if (!res.ok) {
    // Body error Neon tidak berisi secret, tapi batasi panjangnya.
    const body = (await res.text()).slice(0, 300);
    throw new Error(`Neon API ${init.method ?? 'GET'} ${path} → ${res.status}: ${body}`);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

const project = () => requireEnv('NEON_PROJECT_ID');

async function findBranch(name: string): Promise<NeonBranch | undefined> {
  const { branches } = await neon<{ branches: NeonBranch[] }>(`/projects/${project()}/branches`);
  return branches.find((b) => b.name === name);
}

function withSsl(uri: string): string {
  const url = new URL(uri);
  // verify-full = perilaku pg saat ini untuk 'require', tanpa SECURITY WARNING.
  url.searchParams.set('sslmode', 'verify-full');
  return url.toString();
}

async function connectionUri(branchId: string, pooled: boolean): Promise<string> {
  const q = new URLSearchParams({
    branch_id: branchId,
    database_name: process.env.NEON_DATABASE ?? 'neondb',
    role_name: process.env.NEON_ROLE ?? 'neondb_owner',
    pooled: String(pooled),
  });
  const { uri } = await neon<{ uri: string }>(`/projects/${project()}/connection_uri?${q}`);
  return withSsl(uri);
}

export async function createBranch(
  name: string,
  parentName = process.env.NEON_PARENT_BRANCH ?? 'dev',
): Promise<{ branchId: string; databaseUrl: string; directUrl: string }> {
  if (!name.startsWith('ci-')) throw new Error('Nama branch sementara harus diawali "ci-"');
  const parent = await findBranch(parentName);
  if (!parent) throw new Error(`Branch parent "${parentName}" tidak ditemukan`);

  const existing = await findBranch(name);
  const branchId =
    existing?.id ??
    (
      await neon<{ branch: NeonBranch }>(`/projects/${project()}/branches`, {
        method: 'POST',
        body: JSON.stringify({
          branch: { name, parent_id: parent.id },
          endpoints: [{ type: 'read_write' }],
        }),
      })
    ).branch.id;

  return {
    branchId,
    databaseUrl: await connectionUri(branchId, true),
    directUrl: await connectionUri(branchId, false),
  };
}

export async function deleteBranch(name: string): Promise<boolean> {
  if (!name.startsWith('ci-')) throw new Error('Hanya branch "ci-*" yang boleh dihapus otomatis');
  const branch = await findBranch(name);
  if (!branch) return false;
  await neon(`/projects/${project()}/branches/${branch.id}`, { method: 'DELETE' });
  return true;
}

function writeGithubOutput(values: Record<string, string>): void {
  const out = process.env.GITHUB_OUTPUT;
  if (!out) return;
  for (const [key, value] of Object.entries(values)) {
    if (key.endsWith('url')) console.log(`::add-mask::${value}`);
    appendFileSync(out, `${key}=${value}\n`);
  }
}

async function main(): Promise<void> {
  const [cmd, name] = process.argv.slice(2);
  if (!name || (cmd !== 'create' && cmd !== 'delete')) {
    throw new Error('Pemakaian: neon-branch.ts <create|delete> <ci-nama>');
  }
  if (cmd === 'create') {
    const r = await createBranch(name);
    writeGithubOutput({
      branch_id: r.branchId,
      database_url: r.databaseUrl,
      direct_url: r.directUrl,
    });
    console.log(`Branch Neon "${name}" siap (${r.branchId}).`);
  } else {
    const deleted = await deleteBranch(name);
    console.log(deleted ? `Branch Neon "${name}" dihapus.` : `Branch "${name}" tidak ada.`);
  }
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
