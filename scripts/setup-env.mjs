// Buat .env dari .env.example dan isi secret kosong dengan nilai acak.
// Tidak menimpa .env yang sudah ada. Nilai secret tidak dicetak ke terminal.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

if (existsSync('.env')) {
  console.log('.env sudah ada — tidak diubah.');
  process.exit(0);
}

const generators = {
  JWT_ACCESS_SECRET: () => randomBytes(48).toString('base64url'),
  JWT_REFRESH_SECRET: () => randomBytes(48).toString('base64url'),
  OTP_HMAC_SECRET: () => randomBytes(48).toString('base64url'),
  ENCRYPTION_KEY: () => randomBytes(32).toString('base64'),
  BREVO_WEBHOOK_SECRET: () => randomBytes(32).toString('base64url'),
};

const out = readFileSync('.env.example', 'utf8').replace(/^([A-Z0-9_]+)=$/gm, (line, key) =>
  generators[key] ? `${key}=${generators[key]()}` : line,
);
writeFileSync('.env', out, { mode: 0o600 });
console.log(`.env dibuat; secret diisi acak: ${Object.keys(generators).join(', ')}`);
