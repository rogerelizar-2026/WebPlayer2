import { defineConfig } from "vite";
import { copyFileSync, mkdirSync, existsSync } from "fs";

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
    emptyOutDir: true,
    rollupOptions: {
      input: './index.html'
    }
  },
  server: {
    host: "0.0.0.0",
    port: 3000,
    strictPort: true,
  },
});
