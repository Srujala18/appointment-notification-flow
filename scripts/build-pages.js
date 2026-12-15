import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDirectory = join(projectDirectory, 'public');
const outputDirectory = join(projectDirectory, 'dist');

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(outputDirectory, { recursive: true });
await cp(publicDirectory, outputDirectory, { recursive: true });

const indexPath = join(outputDirectory, 'index.html');
const html = await readFile(indexPath, 'utf8');
if (!html.includes('<head>')) {
  throw new Error('Unable to enable the GitHub Pages demo mode in public/index.html.');
}

await writeFile(
  indexPath,
  html.replace(
    '<head>',
    '<head>\n    <meta name="app-mode" content="github-pages">',
  ),
);
await writeFile(join(outputDirectory, '.nojekyll'), '');
console.log('GitHub Pages site generated in dist/.');
