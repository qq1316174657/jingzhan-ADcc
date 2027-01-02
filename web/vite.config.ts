import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { execSync } from 'node:child_process';
import path from 'node:path';

export default defineConfig(({ mode }) => {
  if (mode === 'core') {
    return {
      build: {
        target: 'es2020',
        outDir: 'dist-core',
        emptyOutDir: true,
        lib: {
          entry: path.resolve(__dirname, 'src/core/index.ts'),
          name: 'MirrorTsCore',
          formats: ['iife'],
          fileName: () => 'mirror-core.iife.js',
        },
      },
    };
  }
  return {
    server: {
      host: '127.0.0.1',
      strictPort: false,
    },
    plugins: [
      viteSingleFile(),
      {
        name: 'jingzhan-assemble',
        closeBundle() {
          execSync('python3 ../scripts/build-web.py', {
            cwd: path.resolve(__dirname),
            stdio: 'inherit',
          });
        },
      },
    ],
    build: {
      target: 'es2020',
      outDir: 'dist',
      emptyOutDir: true,
    },
  };
});
