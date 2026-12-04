/**
 * Serves a built `site/` for a local look: `npm run build && npm run preview` (127.0.0.1:8080, `--port N` for another).
 * Only for looking: the page itself is static and needs nothing but a file server.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const FOLDER = fileURLToPath(new URL('.', import.meta.url));
const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
};

/** The server for the files of `root`. */
export function previewServer(folder) {
    const root = resolve(folder);
    return createServer(async (request, response) => {
        const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
        const file = resolve(root, `.${path.endsWith('/') ? `${path}index.html` : path}`);
        if (!file.startsWith(root + sep)) {
            response.writeHead(403).end();
            return;
        }
        try {
            const body = await readFile(file);
            response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
        } catch {
            response.writeHead(404).end('Not found');
        }
    });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    const { values } = parseArgs({ options: { port: { type: 'string', default: '8080' } } });
    previewServer(join(FOLDER, 'site')).listen(Number(values.port), '127.0.0.1', () => {
        console.log(`http://127.0.0.1:${values.port}/`);
    });
}
