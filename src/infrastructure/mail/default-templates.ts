/**
 * Template email bawaan. Modul Template (Fase 10) akan menimpa isi ini dari database
 * (versi ACTIVE); key & variabel harus tetap sama.
 */
export interface EmailTemplate {
  subject: string;
  html: string;
  variables: string[];
}

const layout = (title: string, body: string) => `<!doctype html>
<html lang="id"><body style="margin:0;background:#F6F7F2;font-family:Arial,Helvetica,sans-serif;color:#141A10">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#FFFFFF;border-radius:16px;padding:28px">
<tr><td>
<p style="margin:0 0 20px;font-weight:700;font-size:20px">antarin</p>
<h1 style="margin:0 0 12px;font-size:20px">${title}</h1>
${body}
<p style="margin:28px 0 0;font-size:12px;color:#6B7363">Email ini dikirim otomatis oleh Antarin. Jangan balas email ini.</p>
</td></tr></table></td></tr></table></body></html>`;

const codeBlock = `<p style="margin:16px 0;font-size:32px;letter-spacing:8px;font-weight:700">{{code}}</p>
<p style="margin:0;color:#6B7363">Kode berlaku {{expiresInMinutes}} menit. Jangan berikan kode ini kepada siapa pun, termasuk pihak yang mengaku dari Antarin.</p>`;

export const DEFAULT_EMAIL_TEMPLATES = {
  'auth.verify_email': {
    subject: 'Verifikasi email akun Antarin',
    html: layout(
      'Verifikasi email kamu',
      `<p style="margin:0">Hai {{name}}, masukkan kode berikut untuk mengaktifkan akun Antarin.</p>${codeBlock}`,
    ),
    variables: ['name', 'code', 'expiresInMinutes'],
  },
  'auth.reset_password': {
    subject: 'Kode atur ulang kata sandi Antarin',
    html: layout(
      'Atur ulang kata sandi',
      `<p style="margin:0">Hai {{name}}, gunakan kode berikut untuk membuat kata sandi baru. Abaikan email ini bila kamu tidak memintanya.</p>${codeBlock}`,
    ),
    variables: ['name', 'code', 'expiresInMinutes'],
  },
  'auth.change_email': {
    subject: 'Konfirmasi email baru Antarin',
    html: layout(
      'Konfirmasi email baru',
      `<p style="margin:0">Hai {{name}}, masukkan kode berikut untuk memakai email ini di akun Antarin.</p>${codeBlock}`,
    ),
    variables: ['name', 'code', 'expiresInMinutes'],
  },
  'auth.email_changed': {
    subject: 'Email akun Antarin diubah',
    html: layout(
      'Email akun diubah',
      `<p style="margin:0">Hai {{name}}, email akun Antarin kamu baru saja diubah menjadi {{newEmailMasked}}. Bila ini bukan kamu, segera hubungi Pusat Bantuan.</p>`,
    ),
    variables: ['name', 'newEmailMasked'],
  },
  'auth.password_changed': {
    subject: 'Kata sandi Antarin diubah',
    html: layout(
      'Kata sandi diubah',
      `<p style="margin:0">Hai {{name}}, kata sandi akun Antarin kamu baru saja diubah dan perangkat lain sudah dikeluarkan. Bila ini bukan kamu, segera atur ulang kata sandi lewat "Lupa kata sandi".</p>`,
    ),
    variables: ['name'],
  },
  'partner.approved': {
    subject: 'Pendaftaran Antarin disetujui',
    html: layout(
      'Selamat, pendaftaranmu disetujui!',
      `<p style="margin:0">Hai {{name}}, admin sudah memeriksa data & dokumenmu. {{partnerLabel}} kamu sekarang aktif di Antarin. Silakan masuk ke aplikasi untuk mulai.</p>`,
    ),
    variables: ['name', 'partnerLabel'],
  },
  'partner.needs_fix': {
    subject: 'Ada data pendaftaran Antarin yang perlu diperbaiki',
    html: layout(
      'Ada data yang perlu diperbaiki',
      `<p style="margin:0 0 12px">Hai {{name}}, admin meminta perbaikan sebelum {{partnerLabel}} kamu bisa diaktifkan:</p>
<p style="margin:0 0 12px;white-space:pre-line;background:#FDECE8;border-radius:12px;padding:12px">{{fixes}}</p>
<p style="margin:0">Masuk ke aplikasi, perbaiki yang ditandai, lalu tekan "Kirim ulang untuk ditinjau".</p>`,
    ),
    variables: ['name', 'partnerLabel', 'fixes'],
  },
  'partner.complete_registration': {
    subject: 'Lengkapi pendaftaran mitra Antarin',
    html: layout(
      'Pendaftaranmu belum selesai',
      `<p style="margin:0 0 12px">Hai {{name}}, akunmu sudah aktif, tetapi data {{partnerLabel}} kamu belum dikirim untuk ditinjau admin. Yang masih perlu dilengkapi:</p>
<p style="margin:0 0 12px;white-space:pre-line;background:#F6F7F2;border-radius:12px;padding:12px">{{missing}}</p>
<p style="margin:0">Masuk ke aplikasi, buka "Lengkapi data", lalu tekan "Kirim untuk ditinjau". Setelah disetujui, kamu bisa mulai menerima pesanan.</p>`,
    ),
    variables: ['name', 'partnerLabel', 'missing'],
  },
  'wallet.topup_approved': {
    subject: 'Top up {{code}} berhasil',
    html: layout(
      'Saldo sudah masuk',
      `<p style="margin:0">Hai {{name}}, top up <b>{{code}}</b> sebesar <b>{{amount}}</b> sudah diverifikasi admin dan masuk ke saldo Antarin kamu.</p>`,
    ),
    variables: ['name', 'code', 'amount'],
  },
  'wallet.topup_rejected': {
    subject: 'Top up {{code}} ditolak',
    html: layout(
      'Top up ditolak',
      `<p style="margin:0 0 12px">Hai {{name}}, top up <b>{{code}}</b> sebesar <b>{{amount}}</b> tidak bisa kami setujui:</p>
<p style="margin:0 0 12px;background:#FDECE8;border-radius:12px;padding:12px">{{reason}}</p>
<p style="margin:0">Bila kamu sudah mentransfer, hubungi Pusat Bantuan dengan menyertakan kode top up.</p>`,
    ),
    variables: ['name', 'code', 'amount', 'reason'],
  },
  'wallet.withdrawal_completed': {
    subject: 'Penarikan {{code}} sudah ditransfer',
    html: layout(
      'Penarikan selesai',
      `<p style="margin:0">Hai {{name}}, penarikan <b>{{code}}</b> sebesar <b>{{amount}}</b> sudah ditransfer ke {{bank}}. No. referensi: <b>{{referenceNumber}}</b>.</p>`,
    ),
    variables: ['name', 'code', 'amount', 'bank', 'referenceNumber'],
  },
  'wallet.withdrawal_rejected': {
    subject: 'Penarikan {{code}} ditolak',
    html: layout(
      'Penarikan ditolak',
      `<p style="margin:0 0 12px">Hai {{name}}, penarikan <b>{{code}}</b> sebesar <b>{{amount}}</b> ke {{bank}} ditolak:</p>
<p style="margin:0 0 12px;background:#FDECE8;border-radius:12px;padding:12px">{{reason}}</p>
<p style="margin:0">Saldo sudah dikembalikan ke saldo tersedia.</p>`,
    ),
    variables: ['name', 'code', 'amount', 'bank', 'reason'],
  },
  'ticket.resolved': {
    subject: 'Laporan {{code}}: {{title}}',
    html: layout(
      '{{title}}',
      `<p style="margin:0 0 12px">Hai {{name}}, admin sudah meninjau laporan <b>{{code}}</b>.</p>
<p style="margin:0;background:#F6F7F2;border-radius:12px;padding:12px">{{message}}</p>`,
    ),
    variables: ['name', 'code', 'title', 'message'],
  },
} satisfies Record<string, EmailTemplate>;

export type EmailTemplateKey = keyof typeof DEFAULT_EMAIL_TEMPLATES;
