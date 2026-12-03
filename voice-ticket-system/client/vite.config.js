import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  return {
    // React 17+ automatic JSX runtime: components do not import React themselves.
    esbuild: { jsx: 'automatic' },
    server: {
      // Same-origin /api in development, matching the staging reverse proxy, so no CORS is needed.
      proxy: { '/api': env.VITE_PROXY_TARGET || 'http://localhost:2005' },
    },
  };
});
