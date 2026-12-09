import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    // few workers: the perf / retouch tests use big pixel buffers and many parallel workers ran out of memory
    pool: 'forks',
    maxWorkers: 2,
  },
});
