/** Unit test: file *.spec.ts di dalam src/ */
/** @type {import('jest').Config} */
module.exports = {
  rootDir: 'src',
  moduleFileExtensions: ['js', 'json', 'ts'],
  testRegex: '.*\\.spec\\.ts$',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/../tsconfig.json' }] },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1',
    // client Prisma hasil generate memakai import relatif berakhiran .js
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  testEnvironment: 'node',
  collectCoverageFrom: [
    '**/*.ts',
    '!**/*.module.ts',
    '!main.ts',
    '!infrastructure/prisma/generated/**',
  ],
  coverageDirectory: '../coverage',
};
