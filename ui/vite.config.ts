import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true },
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
