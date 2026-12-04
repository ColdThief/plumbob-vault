import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: process.env.CI ? 45_000 : 30_000,
    hookTimeout: process.env.CI ? 45_000 : 30_000,
    maxWorkers: process.env.CI ? 2 : undefined,
  },
});
