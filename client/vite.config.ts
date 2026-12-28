import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    // Keep audio assets as separate cacheable files instead of inlining data URLs.
    assetsInlineLimit: 0,
    // Three.js / UI / map code / model code are split explicitly so the entry
    // chunk stays small and barrel imports cannot pull heavy data back in.
    rolldownOptions: {
      preserveEntrySignatures: 'allow-extension',
      output: {
        strictExecutionOrder: true,
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            { name: 'three', test: /node_modules[\\/]three[\\/]/ },
            { name: 'ui-vendor', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: 'map-data', test: /(map-registry|world-loader|world-package|compact-data)\.ts$/ },
            { name: 'models', test: /src[\\/]models[\\/]/ },
            { name: 'ui', test: /src[\\/]ui[\\/]/ },
          ],
        },
      },
    },
  },
  server: {
    proxy: {
      '/api': 'http://localhost:8080',
      '/oauth2': 'http://localhost:8080',
      '/ws': { target: 'ws://localhost:8081', ws: true },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
