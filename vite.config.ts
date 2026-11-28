import { defineConfig } from 'vite';

export default defineConfig({
  base: '/3dsketcher/',
  test: {
    include: ['tests/**/*.test.ts'],
  },
} as any);
