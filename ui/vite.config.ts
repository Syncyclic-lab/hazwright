import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  // A test here takes milliseconds, so the default 5-second limit only ever fails a healthy test
  // when the machine itself stops for a while, as GitHub's Windows runner did for 9 seconds on
  // main (run 53105083707). A minute still names a test that truly hangs.
  test: { testTimeout: 60_000, hookTimeout: 60_000 },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-react', test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: 'vendor-tauri', test: /[\\/]node_modules[\\/]@tauri-apps[\\/]/ },
            { name: 'vendor-pdfjs', test: /[\\/]node_modules[\\/]pdfjs-dist[\\/]/ },
            { name: 'vendor-konva', test: /[\\/]node_modules[\\/]konva[\\/]/ },
            { name: 'vendor-pdflib', test: /[\\/]node_modules[\\/](pdf-lib|@pdf-lib)[\\/]/ },
            { name: 'vendor-zip', test: /[\\/]node_modules[\\/]fflate[\\/]/ },
          ],
        },
      },
    },
  },
});
