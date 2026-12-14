/**
 * @fileoverview Shared HTTP server for integration tests.
 * Serves files from the src/ directory over localhost on an ephemeral port,
 * and under /lib/ the files the pages load from npm packages.
 * The root URL serves src/web/index.html, which loads a stand-in for the
 * bridge the app gives the page, as the first script of its head.
 */

import { readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { libraryFiles } from '../../scripts/frontend-libraries.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SRC_DIR = path.resolve(path.join(__dirname, `../../src`));
const STATIC_DIR = path.join(SRC_DIR, `web`);
const INDEX_HTML = path.resolve(path.join(STATIC_DIR, `index.html`));

/** The path the stand-in bridge is served at. */
const STAND_IN_BRIDGE_PATH = `/stand-in-bridge.js`;

/**
 * A bridge for the served page, which has no backend: every call answers
 * `{ success: false }`, a local file loads through its own URL, and
 * mermaid draws in the page. A page given a bridge of its own keeps it.
 */
const STAND_IN_BRIDGE = `window.pageToBackendBridge ??= new Proxy(
  {
    settings: {},
    toDisplayUrl: (url) => url,
    fromDisplayUrl: (url) => url,
    toFolderUrl: () => null,
    getPathForFile: () => '',
    onMenuAction: () => () => {},
    drawMermaid: undefined,
  },
  { get: (target, key) => (key in target ? target[key] : () => Promise.resolve({ success: false })) },
);`;

/**
 * The file in node_modules of each path under /lib/.
 * @type {Map<string, string>}
 */
const LIBRARY_FILES = new Map(
  libraryFiles(path.resolve(path.join(__dirname, `../..`))).map(([file, source]) => [
    `/lib/${file}`,
    source,
  ]),
);

/** @type {Record<string, string>} */
const CONTENT_TYPES = {
  '.html': `text/html`,
  '.js': `application/javascript`,
  '.css': `text/css`,
  '.woff2': `font/woff2`,
};

/**
 * Starts an HTTP server that serves files from the src/ directory.
 * @param {number} [PORT=0] - Port to listen on (0 = ephemeral).
 * @returns {Promise<{ server: import('node:http').Server, baseURL: string }>}
 */
export async function startServer(PORT = 0) {
  const server = createServer(async (req, res) => {
    let urlPath = new URL(req.url ?? `/`, `http://localhost`).pathname;

    if (urlPath === STAND_IN_BRIDGE_PATH) {
      res.writeHead(200, { 'Content-Type': CONTENT_TYPES[`.js`] });
      res.end(STAND_IN_BRIDGE);
      return;
    }

    if (urlPath === `/`) urlPath = `/web/index.html`;

    if (urlPath.includes(`/src/parser`)) {
      urlPath = urlPath.replace(`/src`, ``);
    }

    let filePath = LIBRARY_FILES.get(urlPath) ?? path.resolve(path.join(SRC_DIR, urlPath));
    if (!existsSync(filePath)) {
      filePath = path.resolve(path.join(STATIC_DIR, urlPath));
      if (!existsSync(filePath)) {
        res.writeHead(403);
        res.end(`Forbidden`);
        return;
      }
    }

    try {
      const content =
        filePath === INDEX_HTML
          ? readFileSync(filePath, `utf-8`).replace(
              `<head>`,
              `<head>\n    <script src="${STAND_IN_BRIDGE_PATH}"></script>`,
            )
          : readFileSync(filePath);
      const ext = path.extname(filePath);
      res.writeHead(200, {
        'Content-Type': CONTENT_TYPES[ext] || `application/octet-stream`,
        'Permissions-Policy': `fullscreen=()`,
      });
      res.end(content);
    } catch {
      res.writeHead(404);
      res.end(`Not Found`);
    }
  });

  await new Promise((resolve) => server.listen(PORT, /** @type {() => void} */ (resolve)));
  const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
  const baseURL = `http://localhost:${addr.port}`;
  return { server, baseURL };
}

/**
 * Stops a running HTTP server.
 * @param {import('node:http').Server} server
 */
export async function stopServer(server) {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
