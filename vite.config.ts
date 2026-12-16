import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  // Optional access to import.meta.env can embed the entire exposed environment.
  // The Cockpit sync secret is never a frontend variable, even by accident.
  envPrefix: ['VITE_SYNC_URL', 'VITE_POSITIONS_API_URL', 'VITE_API_URL',
    'VITE_SIGNAL_KEY', 'VITE_SIGNAL_MIN_SCORE', 'VITE_SIGNAL_RELAY_URL'],
  server: {
    port: 3000,
    open: true
  }
});
