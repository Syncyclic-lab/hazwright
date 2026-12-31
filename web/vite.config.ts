import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

/** The one change to the screens: they get web/api.ts where they ask for ui/src/study/api.ts. */
const browserApi: Plugin = {
  name: 'browser-api',
  enforce: 'pre',
  resolveId(source, importer) {
    if (/^\.\.?\/(study\/)?api$/.test(source) && importer?.includes('/ui/src/')) return fileURLToPath(new URL('api.ts', import.meta.url));
  },
};

/** Claude's page viewer isolates the page, where "crossorigin" can stop its own files loading. */
const plainTags: Plugin = {
  name: 'plain-tags',
  transformIndexHtml: { order: 'post', handler: (html) => html.replaceAll(' crossorigin', '') },
};

export default defineConfig({
  base: './', // the page is served from a folder, not from the top of a site
  plugins: [browserApi, react(), plainTags],
  build: { target: 'es2022', chunkSizeWarningLimit: 2000, assetsInlineLimit: 0, modulePreload: false },
});
