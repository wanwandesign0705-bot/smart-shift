import { defineConfig } from 'vite';
import { securityHeaders } from './scripts/security-headers.js';

export default defineConfig({
  plugins: [securityHeaders()],
  build: {
    // ExcelJS（約0.9MB）は「Excel出力」を押したときだけ読み込む別ファイルなので、警告の上限を上げておく
    chunkSizeWarningLimit: 1000,
  },
});
