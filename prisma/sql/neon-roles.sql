-- ============================================================================
-- Pemisahan role Neon (task.md bagian 0b). Jalankan SEKALI per branch induk
-- (`production`, lalu `dev` — branch turunan ikut mewarisi role & grant).
--
-- 1. Buat role `migrator` lewat Neon Console/API (role dari Console menjadi anggota
--    neon_superuser → boleh DDL & CREATE EXTENSION). Pakai untuk DIRECT_URL di CI/migrate.
-- 2. Login sebagai `migrator` di SQL Editor, lalu jalankan skrip ini.
-- 3. Set sandi app_dev & analyst secara manual (JANGAN commit sandi):
--      ALTER ROLE app_dev PASSWORD '<acak ≥ 24 karakter>';
--      ALTER ROLE analyst PASSWORD '<acak ≥ 24 karakter>';
--    Role yang dibuat via SQL TIDAK menjadi neon_superuser → hak minimal.
-- ============================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_dev') THEN
    CREATE ROLE app_dev LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'analyst') THEN
    CREATE ROLE analyst LOGIN;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- app_dev: aplikasi. Baca/tulis data tabel aplikasi, TANPA DDL.
-- ---------------------------------------------------------------------------
GRANT CONNECT ON DATABASE neondb TO app_dev;
GRANT USAGE ON SCHEMA public TO app_dev;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_dev;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO app_dev;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_dev; -- fungsi PostGIS
-- Tabel baru yang dibuat migrator otomatis bisa dipakai app_dev
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_dev;
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO app_dev;
-- Ledger: riwayat jurnal tidak boleh diubah/dihapus aplikasi (diatur ulang di Fase 5
-- saat tabel journal_* dibuat: REVOKE UPDATE, DELETE ... FROM app_dev).

-- ---------------------------------------------------------------------------
-- analyst: READ-ONLY dan hanya lewat view di schema `analytics`
-- (view tidak memuat hash sandi, token, OTP/PIN, nomor rekening).
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS analytics AUTHORIZATION migrator;
GRANT CONNECT ON DATABASE neondb TO analyst;
REVOKE ALL ON SCHEMA public FROM analyst;
GRANT USAGE ON SCHEMA analytics TO analyst;
GRANT SELECT ON ALL TABLES IN SCHEMA analytics TO analyst;
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA analytics
  GRANT SELECT ON TABLES TO analyst;
ALTER ROLE analyst SET default_transaction_read_only = on;
ALTER ROLE analyst SET statement_timeout = '60s';
