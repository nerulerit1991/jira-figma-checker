import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  server: {
    port: Number(process.env.PORT) || 5173,
    // A port set on purpose (PORT, e.g. by MyTeam) must be that port; the default moves on to the next free one when
    // 5173 is taken (e.g. by another project's dev server).
    strictPort: Boolean(process.env.PORT),
    proxy: { '/api': `http://127.0.0.1:${process.env.API_PORT || 3001}` },
  },
});
