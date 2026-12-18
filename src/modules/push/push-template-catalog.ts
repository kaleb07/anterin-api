import { OFFER_NEW, PUSH_RULES } from './push-templates';

/**
 * Katalog template TEKS push notification (A10, jenis "Push"). Satu template per type notifikasi
 * yang di-push; key template = `push.<type>`. Isi bawaan `{{title}}` / `{{body}}` = teks yang
 * dibuat sistem (sama dengan notifikasi in-app), sehingga tanpa perubahan admin push tetap sama
 * persis seperti sebelumnya. Template hanya memengaruhi PUSH – notifikasi in-app tidak berubah.
 */
export const PUSH_TEMPLATE_PREFIX = 'push.';
export const pushTemplateKey = (type: string) => `${PUSH_TEMPLATE_PREFIX}${type}`;

/** Batas teks hasil render (notifikasi HP memotong teks panjang). */
export const PUSH_TITLE_MAX = 100;
export const PUSH_BODY_MAX = 300;

export const DEFAULT_PUSH_TITLE = '{{title}}';
export const DEFAULT_PUSH_BODY = '{{body}}';

export interface PushTemplateMeta {
  /** Nama di daftar admin. */
  title: string;
  /** Kapan dikirim & ke siapa. */
  description: string;
  variables: string[];
  /** Contoh nilai variabel untuk pratinjau admin. */
  sample: Record<string, string>;
}

/** Variabel umum: `title` & `body` = teks bawaan sistem; `code` = kode pesanan/kiriman. */
const JOB_VARS = ['title', 'body', 'code'];
const BASE_VARS = ['title', 'body'];

type Entry = [
  type: string,
  title: string,
  description: string,
  sampleTitle: string,
  sampleBody: string,
];

const JOB: Entry[] = [
  [
    'order.new',
    'Merchant – pesanan baru',
    'Pesanan masuk ke warung; harus diterima < 5 menit (kritis).',
    'Pesanan baru',
    'ANT-4821 · 3 item — terima dalam 5 menit.',
  ],
  [
    'order.accepted',
    'Pelanggan – pesanan diterima warung',
    'Warung menerima pesanan.',
    'Pesanan diterima warung',
    'Bakmi Jowo sudah menerima pesananmu.',
  ],
  [
    'order.cooking',
    'Pelanggan – pesanan dimasak',
    'Warung mulai memasak.',
    'Pesanan sedang dimasak',
    'Bakmi Jowo mulai memasak pesananmu.',
  ],
  [
    'order.courier_assigned',
    'Pelanggan & warung – kurir ditemukan',
    'Kurir menerima order makanan.',
    'Kurir ditemukan',
    'Budi akan mengambil pesananmu di Bakmi Jowo.',
  ],
  [
    'order.courier_reassigning',
    'Pelanggan & warung – kurir diganti',
    'Admin mengganti kurir; kurir pengganti dicari.',
    'Mencari kurir pengganti',
    'Kami sedang mencarikan kurir lain untuk pesananmu di Bakmi Jowo.',
  ],
  [
    'order.picked_up',
    'Pelanggan – pesanan diantar',
    'Kurir sudah mengambil pesanan.',
    'Kurir menuju alamatmu',
    'Budi membawa pesanan Bakmi Jowo.',
  ],
  [
    'order.delivered',
    'Pelanggan – pesanan sampai',
    'Pesanan diserahkan ke pelanggan.',
    'Pesanan sampai',
    'Selamat menikmati! Beri ulasan untuk Bakmi Jowo.',
  ],
  [
    'order.settled',
    'Merchant & kurir – pesanan selesai',
    'Dana pesanan cair ke saldo mitra.',
    'Pesanan selesai',
    'Rp45.000 dari ANT-4821 masuk ke saldo warung.',
  ],
  [
    'order.rejected',
    'Pelanggan – pesanan ditolak warung',
    'Warung menolak; saldo dikembalikan.',
    'Pesanan ditolak warung',
    'Bakmi Jowo tidak bisa memproses pesanan. Saldo Rp52.000 dikembalikan.',
  ],
  [
    'order.auto_cancelled',
    'Pelanggan & warung – batal otomatis',
    'Warung tidak merespons dalam 5 menit.',
    'Pesanan batal otomatis',
    'Warung tidak merespons dalam 5 menit. Saldo Rp52.000 dikembalikan.',
  ],
  [
    'order.cancelled_by_customer',
    'Merchant & kurir – dibatalkan pelanggan',
    'Pelanggan membatalkan sebelum dimasak.',
    'Pesanan dibatalkan pelanggan',
    'ANT-4821 dibatalkan sebelum dimasak. Jangan diproses.',
  ],
  [
    'order.cancelled_by_admin',
    'Semua pihak – dibatalkan admin',
    'Admin membatalkan pesanan makanan.',
    'Pesanan dibatalkan admin',
    'ANT-4821 dibatalkan oleh tim Antarin.',
  ],
  [
    'order.items_removed',
    'Pelanggan – menu habis dihapus',
    'Warung menghapus menu yang habis; selisih dikembalikan.',
    'Ada menu yang habis',
    'Es teh manis dihapus dari ANT-4821. Selisih Rp5.000 dikembalikan ke saldo.',
  ],
  [
    'job.reassigned',
    'Kurir – order dialihkan admin',
    'Admin mengalihkan order ke kurir lain.',
    'Order dialihkan admin',
    'ANT-4821 dialihkan ke kurir lain oleh tim Antarin. Pendapatan Rp0.',
  ],
  [
    'parcel.courier_assigned',
    'Pengirim – kurir ditugaskan',
    'Kurir menerima kiriman barang.',
    'Kurir ditugaskan',
    'Budi menuju lokasi jemput.',
  ],
  [
    'parcel.courier_reassigning',
    'Pengirim – kurir diganti',
    'Admin mengganti kurir kiriman.',
    'Mencari kurir pengganti',
    'Kami sedang mencarikan kurir lain untuk kiriman KRM-2210.',
  ],
  [
    'parcel.picked_up',
    'Pengirim – paket diambil',
    'Kurir sudah menjemput paket.',
    'Paket sudah diambil kurir',
    'Kiriman ke Rina sedang diantar Budi.',
  ],
  [
    'parcel.delivered',
    'Pengirim – paket diterima',
    'Paket diserahkan ke penerima.',
    'Paket diterima',
    'Kiriman KRM-2210 ke Rina sudah diterima.',
  ],
  [
    'parcel.settled',
    'Kurir – kiriman selesai',
    'Pendapatan kiriman cair ke saldo kurir.',
    'Kiriman selesai',
    'Pendapatan Rp18.000 dari KRM-2210 masuk ke saldo.',
  ],
  [
    'parcel.no_courier',
    'Pengirim – kurir tidak ditemukan',
    'Tidak ada kurir; saldo dikembalikan.',
    'Kurir tidak ditemukan',
    'Saldo Rp20.000 untuk KRM-2210 dikembalikan.',
  ],
  [
    'parcel.cancelled_by_sender',
    'Kurir – dibatalkan pengirim',
    'Pengirim membatalkan kiriman (K12).',
    'Order dibatalkan pengirim',
    'KRM-2210 dibatalkan. Pendapatan Rp0, tidak memengaruhi rating.',
  ],
  [
    'parcel.cancelled_by_admin',
    'Pengirim & kurir – dibatalkan admin',
    'Admin membatalkan kiriman.',
    'Kiriman dibatalkan admin',
    'KRM-2210 dibatalkan oleh tim Antarin.',
  ],
  [
    'report.submitted',
    'Pelapor – laporan terkirim',
    'Laporan kendala diterima & ditinjau admin.',
    'Laporan terkirim',
    'KND-0918 untuk ANT-4821 sedang ditinjau admin (maks. 1×24 jam).',
  ],
  [
    'report.resolved',
    'Pelapor – laporan diputuskan',
    'Admin memutuskan laporan kendala.',
    'Laporan diputuskan',
    'Refund Rp15.000 untuk ANT-4821 sudah masuk ke saldo.',
  ],
];

const OTHER: Entry[] = [
  [
    'wallet.topup_review',
    'Top up – sedang diverifikasi',
    'Bukti transfer diterima, menunggu admin.',
    'Top up sedang diverifikasi',
    'Bukti transfer Rp100.123 sedang dicek admin.',
  ],
  [
    'wallet.topup_approved',
    'Top up – berhasil',
    'Admin menyetujui top up.',
    'Top up berhasil',
    'Saldo Rp100.123 sudah masuk.',
  ],
  [
    'wallet.topup_rejected',
    'Top up – ditolak',
    'Bukti transfer ditolak admin.',
    'Top up ditolak',
    'Bukti transfer tidak terbaca. Unggah ulang dalam 24 jam.',
  ],
  [
    'wallet.withdrawal_completed',
    'Penarikan – ditransfer',
    'Admin mentransfer penarikan saldo.',
    'Penarikan ditransfer',
    'Rp500.000 sudah dikirim ke BCA •••• 7890.',
  ],
  [
    'wallet.withdrawal_rejected',
    'Penarikan – ditolak',
    'Penarikan ditolak; saldo kembali.',
    'Penarikan ditolak',
    'Nama rekening tidak sesuai. Saldo Rp500.000 dikembalikan.',
  ],
  [
    'wallet.adjusted',
    'Saldo – penyesuaian admin',
    'Admin menambah/mengoreksi saldo.',
    'Saldo ditambahkan',
    '+Rp15.000 oleh tim Antarin: refund tiket KND-0918',
  ],
  [
    'wallet.refund_charged',
    'Mitra – saldo dipotong refund',
    'Saldo mitra dipotong untuk refund laporan.',
    'Saldo dipotong untuk refund',
    'Rp15.000 untuk refund ANT-4821 (KND-0918).',
  ],
  [
    'partner.approved',
    'Mitra – pendaftaran disetujui',
    'Admin menyetujui pendaftaran merchant/kurir.',
    'Pendaftaran disetujui',
    'Selamat! Akun mitramu sudah aktif.',
  ],
  [
    'partner.needs_fix',
    'Mitra – pendaftaran perlu diperbaiki',
    'Admin meminta perbaikan data pendaftaran.',
    'Pendaftaran perlu diperbaiki',
    'Foto KTP buram. Perbaiki lalu kirim ulang.',
  ],
  [
    'area.deactivated',
    'Kurir – wilayah kerja dinonaktifkan',
    'Admin menonaktifkan area kerja kurir.',
    'Wilayah kerja dinonaktifkan',
    'Coblong sedang tidak melayani pesanan. Pilih wilayah kerja lain.',
  ],
  [
    'area.available',
    'Pelanggan – area sudah tersedia',
    'Area di daftar tunggu pelanggan sudah dilayani.',
    'Antarin sudah tersedia',
    'Sekarang kamu bisa pesan di Jatinangor.',
  ],
];

function meta([, title, description, sampleTitle, sampleBody]: Entry, vars: string[]) {
  return {
    title,
    description,
    variables: vars,
    sample: {
      title: sampleTitle,
      body: sampleBody,
      ...(vars.includes('code') && { code: 'ANT-4821' }),
    },
  };
}

export const PUSH_TEMPLATE_CATALOG: Record<string, PushTemplateMeta> = {
  [OFFER_NEW]: {
    title: 'Kurir – tawaran order baru',
    description:
      'Broadcast rebutan ke kurir online di sekitar (kritis, berlaku 30 dtk). Tanpa alamat.',
    variables: ['title', 'body', 'code', 'layanan', 'pendapatan'],
    sample: {
      title: 'Ada order baru!',
      body: 'Pesanan makanan ANT-4821 • Rp12.000. Buka aplikasi untuk menerima.',
      code: 'ANT-4821',
      layanan: 'Pesanan makanan',
      pendapatan: 'Rp12.000',
    },
  },
  ...Object.fromEntries(JOB.map((e) => [e[0], meta(e, JOB_VARS)])),
  ...Object.fromEntries(OTHER.map((e) => [e[0], meta(e, BASE_VARS)])),
};

/** Jaga-jaga: setiap type yang di-push punya entri katalog (diuji unit). */
export const missingPushTemplates = (): string[] =>
  Object.keys(PUSH_RULES).filter((t) => !PUSH_TEMPLATE_CATALOG[t]);
