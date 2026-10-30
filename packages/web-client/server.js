// Servidor HTTP estático mínimo para o front — frente P2.
// Sem dependências externas (usa http/fs nativos).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'public');
const port = Number(process.env.PORT ?? 3000);

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

http.createServer((req, res) => {
  const file = req.url === '/' ? 'index.html' : req.url.slice(1);
  const full = path.join(dir, path.normalize(file));
  if (!full.startsWith(dir)) { res.writeHead(403).end(); return; }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'content-type': types[path.extname(full)] ?? 'text/plain' });
    res.end(data);
  });
}).listen(port, () => console.log(`[web] servindo em http://localhost:${port}`));
