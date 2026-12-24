import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    environment: 'node',
    include: [
      'src/**/*.test.ts',
      'worker/index.test.js',
      'worker-image-delivery/**/*.test.js',
      'worker-analytics/**/*.test.js',
    ],
  },
})