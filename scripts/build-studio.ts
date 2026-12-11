import fs from 'node:fs/promises';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');
const OUT_DIR = path.join(ROOT_DIR, 'dist', 'studio');

async function collectFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

async function buildStudio(): Promise<void> {
  await fs.rm(OUT_DIR, { recursive: true, force: true });
  await fs.mkdir(OUT_DIR, { recursive: true });

  const allFiles = await collectFiles(SRC_DIR);
  let compiledCount = 0;

  for (const file of allFiles) {
    const rel = path.relative(SRC_DIR, file);
    const ext = path.extname(file).toLowerCase();

    if (ext === '.ts') {
      const source = await fs.readFile(file, 'utf8');
      const stripped = stripTypeScriptTypes(source, { mode: 'strip' });
      const jsCode = stripped.replace(/(from\s+['"]\.{1,2}\/[^'"]*?)\.ts(['"])/g, '$1.js$2');
      const destPath = path.join(OUT_DIR, 'src', rel.replace(/\.ts$/, '.js'));
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      await fs.writeFile(destPath, jsCode, 'utf8');
      compiledCount++;
    } else if (file.endsWith(path.join('studio', 'index.html'))) {
      const html = await fs.readFile(file, 'utf8');
      const builtHtml = html
        .replace('./src/studio/main.ts', './src/studio/main.js')
        .replace('/src/studio/main.ts', './src/studio/main.js')
        .replace('/src/studio/styles.css', './src/studio/styles.css');
      await fs.writeFile(path.join(OUT_DIR, 'index.html'), builtHtml, 'utf8');
    } else if (file.endsWith(path.join('studio', 'styles.css'))) {
      const destCss = path.join(OUT_DIR, 'src', rel);
      await fs.mkdir(path.dirname(destCss), { recursive: true });
      await fs.copyFile(file, destCss);
    }
  }

  console.log(`Build estático concluído em dist/studio/ (${compiledCount} módulos JS compilados).`);
}

await buildStudio();
