import vue from '@vitejs/plugin-vue';
import vuetify from 'vite-plugin-vuetify';
import { defineConfig } from 'vitest/config';
import { brand } from './src/brand/brand.ts';

const core = `http://127.0.0.1:${process.env.NEXUM_PORT || 8642}`;

export default defineConfig({
  plugins: [
    vue(),
    vuetify({ autoImport: true }),
    {
      name: 'brand-html',
      transformIndexHtml: (html) => html.replaceAll('%BRAND_NAME%', brand.name),
    },
  ],
  define: {
    __VUE_I18N_LEGACY_API__: false,
    __VUE_I18N_FULL_INSTALL__: false,
    __INTLIFY_PROD_DEVTOOLS__: false,
  },
  build: { target: 'es2022' },
  server: {
    // Host is kept as sent by the browser, because the core compares it with Origin.
    proxy: { '/api': { target: core, ws: true, changeOrigin: false } },
  },
  test: {
    name: 'app',
    environment: 'happy-dom',
    include: ['test/**/*.test.ts'],
    // Its components import CSS, which Node cannot.
    server: { deps: { inline: ['vuetify'] } },
  },
});
