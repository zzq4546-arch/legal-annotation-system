import { defineConfig, loadEnv } from 'vite'

const backend = loadEnv('development', '.', 'LOCAL_API_URL').LOCAL_API_URL || 'http://127.0.0.1:8080'
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(backend)) throw Error('开发代理仅允许本机后端')

export default defineConfig({
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: { groups: [{ name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ }] },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: { '/actuator/health': backend, '/api/v1': backend },
  },
})
