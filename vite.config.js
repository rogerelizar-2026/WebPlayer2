import { defineConfig } from "vite";
import { copyFileSync, mkdirSync, existsSync } from "fs";

// Simple plugin to copy static files for file:// compatibility
function copyStaticFiles() {
  return {
    name: 'copy-static',
    writeBundle() {
      if (!existsSync('dist')) mkdirSync('dist', { recursive: true });
      copyFileSync('index.html', 'dist/index.html');
      copyFileSync('style.css', 'dist/style.css');
      copyFileSync('app.js', 'dist/app.js');
    }
  };
}

export default defineConfig({
  plugins: [copyStaticFiles()],
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: './index.html',
      output: {
        entryFileNames: '[name].js',
        assetFileNames: '[name].[ext]'
      }
    }
  },
  server: {
    host: "0.0.0.0",
    port: 3000,
    strictPort: true,
  },
});
