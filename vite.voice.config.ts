import { defineConfig } from 'vite';
import { resolve } from 'path';

// Second bundle: the in-browser voice call, loaded on demand by the chat widget.
export default defineConfig({
  build: {
    lib: {
      entry: resolve(__dirname, 'src/voice/entry.ts'),
      name: 'MemoxChatEmbedVoice',
      formats: ['iife'],
      fileName: () => 'chat-embed-voice.js',
    },
    outDir: 'dist',
    emptyOutDir: false,
    minify: 'terser',
    cssCodeSplit: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
