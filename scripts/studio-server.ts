import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STUDIO_DIR = path.join(ROOT_DIR, 'src', 'studio');
const PORT = Number(process.env.PORT ?? 4173);

const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

function resolveSafePath(urlPath: string): string | null {
  const clean = decodeURIComponent(urlPath.split('?')[0]);
  if (clean === '/' || clean === '/index.html') {
    return path.join(STUDIO_DIR, 'index.html');
  }
  if (clean === '/styles.css') {
    return path.join(STUDIO_DIR, 'styles.css');
  }

  const relative = clean.replace(/^\/+/, '');
  const resolved = path.resolve(ROOT_DIR, relative);
  if (resolved !== ROOT_DIR && !resolved.startsWith(ROOT_DIR + path.sep)) {
    return null;
  }
  return resolved;
}

const server = http.createServer(async (req, res) => {
  try {
    const filePath = resolveSafePath(req.url ?? '/');
    if (!filePath) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Acesso negado.');
      return;
    }

    const stat = await fs.stat(filePath).catch(() => null);
    if (!stat || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Arquivo não encontrado.');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.ts') {
      const tsSource = await fs.readFile(filePath, 'utf8');
      const jsCode = stripTypeScriptTypes(tsSource, { mode: 'strip' });
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(jsCode);
      return;
    }

    const content = await fs.readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME_MAP[ext] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(content);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`Erro interno no servidor do estúdio: ${message}`);
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Font Creator Studio rodando em http://localhost:${PORT}`);
});
