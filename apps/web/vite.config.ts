import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const target = process.env.DSH_API_URL ?? 'http://127.0.0.1:3000'

export default defineConfig({
  base: '/console/',
  plugins: [react()],
  server: { proxy: { '/admin': target, '/v1': target } },
})
