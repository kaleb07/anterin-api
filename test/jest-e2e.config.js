/** E2E: Supertest + Testcontainers (Postgres+PostGIS, Redis). Butuh Docker. */
/** @type {import('jest').Config} */
module.exports = {
  rootDir: '..',
  moduleFileExtensions: ['js', 'json', 'ts'],
  testRegex: 'test/e2e/.*\\.e2e-spec\\.ts$',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }] },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  testEnvironment: 'node',
  globalSetup: '<rootDir>/test/setup/global-setup.ts',
  globalTeardown: '<rootDir>/test/setup/global-teardown.ts',
  setupFiles: ['<rootDir>/test/setup/env.ts'],
  // Alur panjang (mis. pendaftaran kurir ±25 request) di CI: runner GitHub (AS) ↔ Neon (Singapore)
  // menambah latensi tiap query; 60 dtk cukup di lokal tapi terlampaui di CI.
  testTimeout: 180_000,
  maxWorkers: 1,
};
