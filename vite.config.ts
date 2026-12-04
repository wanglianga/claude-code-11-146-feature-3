import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 纯前端工程：所有配准/合成均在浏览器内完成，无外部识别服务。
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    strictPort: true,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // 全范围直接参考扫描会逐像素累加约 2e9 像素对，允许较长耗时。
    testTimeout: 30000,
  },
  build: {
    target: 'ES2022',
    sourcemap: false,
  },
});
