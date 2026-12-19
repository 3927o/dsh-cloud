import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const target = process.env.DSH_API_URL ?? 'http://127.0.0.1:3000'

export default defineConfig({
  base: '/console/',
  plugins: [react()],
  // 平台写请求会比对浏览器的 Origin 与 Host。
  server: { proxy: { '/platform': { target, changeOrigin: false } } },
})
