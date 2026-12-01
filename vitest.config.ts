import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Untergrenze 1 Worker: Die Runner auf node-4 setzen seit 27.11.2026
  // VITEST_MAX_THREADS/FORKS=3 gegen Ueberlast. vitest 2.x nimmt als Untergrenze
  // sonst "Kerne minus 1" (11) und bricht mit "minThreads and maxThreads must
  // not conflict" ab, bevor ein Test laeuft.
  test: {
    include: ['src/__tests__/**/*.test.ts'],
    setupFiles: ['./vitest.setup.ts'],
    poolOptions: { threads: { minThreads: 1 }, forks: { minForks: 1 } },
  },
});
