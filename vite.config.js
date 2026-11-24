import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The published page carries the same browser security policy as public/_headers
const pagePolicy = {
  name: 'page-policy',
  apply: 'build',
  transformIndexHtml() {
    const policy = readFileSync(new URL('./public/_headers', import.meta.url), 'utf8')
      .match(/Content-Security-Policy: (.*)/)[1].trim().replace(/frame-ancestors [^;]*; ?/, '');
    return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' }];
  }
};

export default defineConfig({
  plugins: [react(), pagePolicy],
  server: {
    port: 3000,
    open: false,
    host: true
  },
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-router-dom', 'lucide-react', 'recharts', 'clsx', 'tailwind-merge']
  }
});
