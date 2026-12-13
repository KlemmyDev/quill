import { mergeConfig } from 'vite'
import base from '../vite.config'
export default mergeConfig(base, {
  server: { port: 3017, strictPort: true, host: '127.0.0.1', proxy: { '/api': { target: 'http://127.0.0.1:8797', changeOrigin: false } } },
})
