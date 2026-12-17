import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as {
  version: string;
};

function airnoteVersionManifestPlugin(manifest: {
  version: string;
  buildId: string;
  builtAt: number;
}): Plugin {
  const payload = JSON.stringify(manifest);
  return {
    name: 'airnote-version-manifest',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url || '').split('?')[0];
        if (pathname !== '/version.json') {
          next();
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.end(payload);
      });
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: `${payload}\n`,
      });
    },
  };
}

export default defineConfig(({ command }) => {
  const builtAt = Date.now();
  const buildId =
    command === 'build'
      ? `${pkg.version}-${builtAt.toString(36)}-${crypto.randomBytes(3).toString('hex')}`
      : 'dev';
  const manifest = {
    version: pkg.version,
    buildId,
    builtAt,
  };

  return {
    plugins: [react(), tailwindcss(), airnoteVersionManifestPlugin(manifest)],
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      __APP_BUILD_ID__: JSON.stringify(buildId),
    },
    resolve: {
      alias: {
        '@shared': path.resolve(__dirname, 'src/shared'),
        '@client': path.resolve(__dirname, 'src/client'),
      },
    },
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: `http://127.0.0.1:${process.env.PORT || 3100}`,
          changeOrigin: false,
        },
      },
    },
    build: {
      outDir: 'dist/client',
      emptyOutDir: true,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/react') || id.includes('node_modules/react-dom')) {
              return 'vendor-react';
            }
            if (id.includes('node_modules/lowlight') || id.includes('node_modules/highlight.js')) {
              return 'vendor-highlight';
            }
            if (id.includes('node_modules/@tiptap') || id.includes('node_modules/prosemirror')) {
              return 'vendor-tiptap';
            }
            return undefined;
          },
        },
      },
    },
  };
});
