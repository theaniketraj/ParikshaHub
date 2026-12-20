import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/svc/app': { target: 'http://localhost:3001', rewrite: (p) => p.replace(/^\/svc\/app/, '') },
      '/svc/pay': { target: 'http://localhost:3002', rewrite: (p) => p.replace(/^\/svc\/pay/, '') },
      '/svc/ops': { target: 'http://localhost:3003', rewrite: (p) => p.replace(/^\/svc\/ops/, '') },
      '/svc/assess': { target: 'http://localhost:3004', rewrite: (p) => p.replace(/^\/svc\/assess/, '') },
      '/svc/results': { target: 'http://localhost:3005', rewrite: (p) => p.replace(/^\/svc\/results/, '') },
      '/svc/integ': { target: 'http://localhost:3006', rewrite: (p) => p.replace(/^\/svc\/integ/, '') },
      '/svc/gw': { target: 'http://localhost:4001', rewrite: (p) => p.replace(/^\/svc\/gw/, '') },
      '/svc/sms': { target: 'http://localhost:4002', rewrite: (p) => p.replace(/^\/svc\/sms/, '') },
      '/svc/wa': { target: 'http://localhost:4003', rewrite: (p) => p.replace(/^\/svc\/wa/, '') },
      '/svc/hub': { target: 'http://localhost:4004', rewrite: (p) => p.replace(/^\/svc\/hub/, '') },
      '/svc/dept': { target: 'http://localhost:4005', rewrite: (p) => p.replace(/^\/svc\/dept/, '') },
    },
  },
});
