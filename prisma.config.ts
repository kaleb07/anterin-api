import { defineConfig } from 'prisma/config';

// Prisma 7 tidak lagi memuat .env otomatis. Muat bila ada (dev); di CI/prod env sudah di-set.
try {
  process.loadEnvFile();
} catch {
  /* .env tidak ada – pakai env proses */
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    // `node --import tsx` (bukan binari `tsx`) agar `npx prisma db seed` juga jalan tanpa pnpm:
    // binari node_modules/.bin hanya ada di PATH saat lewat script pnpm.
    seed: 'node --import tsx prisma/seed.ts',
  },
  datasource: {
    // CLI (migrate/seed/studio) HANYA lewat koneksi UNPOOLED Neon (DIRECT_URL): DDL tidak boleh
    // lewat PgBouncer, jadi sengaja tidak ada fallback ke DATABASE_URL (pooled).
    // App memakai DATABASE_URL lewat driver adapter di PrismaService.
    // `prisma generate` tidak butuh koneksi DB, jadi nilai kosong aman.
    url: process.env.DIRECT_URL || '',
  },
});
