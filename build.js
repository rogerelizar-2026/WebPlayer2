import { copyFileSync, mkdirSync, existsSync } from 'fs';

// Simple build script - just copy files for file:// compatibility
if (!existsSync('dist')) {
  mkdirSync('dist', { recursive: true });
}

copyFileSync('index.html', 'dist/index.html');
copyFileSync('style.css', 'dist/style.css');
copyFileSync('app.js', 'dist/app.js');

console.log('✓ Build complete: 3 files copied to dist/');
console.log('  - dist/index.html');
console.log('  - dist/style.css');
console.log('  - dist/app.js');
