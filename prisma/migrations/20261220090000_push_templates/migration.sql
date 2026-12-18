-- Template teks push notification (A10, jenis "Push"). Baris template di-seed saat boot.
ALTER TYPE "TemplateKind" ADD VALUE IF NOT EXISTS 'PUSH';
