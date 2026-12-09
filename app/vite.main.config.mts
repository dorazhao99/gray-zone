import { defineConfig } from 'vite';

// https://vitejs.dev/config
export default defineConfig({
  build: {
    rollupOptions: {
      // Native module + ESM package that spawns its own bundled CLI binary:
      // load both from node_modules at runtime instead of bundling them.
      external: ['better-sqlite3', '@anthropic-ai/claude-agent-sdk'],
    },
  },
});
