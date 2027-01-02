import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { SOURCE_REPO_URL } from "./src/config.js";

const here = dirname(fileURLToPath(import.meta.url));
const stockfish = dirname(createRequire(import.meta.url).resolve("stockfish/package.json"));
const { version } = JSON.parse(readFileSync(join(stockfish, "package.json")));

// The engine finds its .wasm by its own file name, so both are published as they
// are, in a folder named after the version. Only the lite single-threaded build:
// it runs everywhere, and the full one is larger than Cloudflare Pages allows.
const ENGINE = "stockfish-19-lite-single";
const engineFiles = {
  [`engine/${version}/${ENGINE}.js`]: [join(stockfish, "bin", `${ENGINE}.js`), "text/javascript"],
  [`engine/${version}/${ENGINE}.wasm`]: [join(stockfish, "bin", `${ENGINE}.wasm`), "application/wasm"],
  "engine/Copying.txt": [join(stockfish, "Copying.txt"), "text/plain"],
};

const publishEngine = {
  name: "publish-engine",
  configurePreviewServer(server) {
    // Match public/_headers for hashed assets and the versioned engine.
    // WebKit can reject revalidated worker scripts under COEP on a second
    // start when preview uses its default no-cache instead of immutable.
    server.middlewares.use((request, response, next) => {
      const path = request.url.split("?")[0];
      if (path.startsWith("/assets/") || path.startsWith(`/engine/${version}/`)) {
        response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      }
      next();
    });
  },
  generateBundle() {
    if (!SOURCE_REPO_URL) this.warn("SOURCE_REPO_URL in src/config.js is empty. Set it before publishing, as the GPL requires a link to the source.");
    for (const [fileName, [path]] of Object.entries(engineFiles)) {
      this.emitFile({ type: "asset", fileName, source: readFileSync(path) });
    }
  },
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const file = engineFiles[request.url.split("?")[0].slice(1)];
      if (!file) return next();
      response.setHeader("Content-Type", file[1]);
      response.end(readFileSync(file[0]));
    });
  },
};

// What the site needs without a connection is everything it consists of. The
// service worker gets the list once all files are written.
const offline = {
  name: "offline",
  apply: "build",
  writeBundle({ dir }) {
    const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((file) => file.isFile())
      .map((file) => relative(dir, join(file.parentPath, file.name)).replaceAll("\\", "/"))
      .filter((name) => !["_headers", "sw.js", "index.html", "engine/Copying.txt"].includes(name)).sort();
    const hash = createHash("sha256");
    for (const name of [...files, "index.html"]) hash.update(name).update(readFileSync(join(dir, name)));
    const code = readFileSync(join(here, "src/sw.js"), "utf8");
    writeFileSync(join(dir, "sw.js"), code.replace("__VERSION__", JSON.stringify(hash.digest("hex").slice(0, 16))).replace("__FILES__", JSON.stringify(files)));
  },
};

// The preview server sends what Cloudflare Pages will send for every file, so
// that a mistake in _headers shows up before publishing.
function headersForEveryFile() {
  const lines = readFileSync(join(here, "public/_headers"), "utf8").split(/\r?\n/);
  const start = lines.indexOf("/*") + 1;
  const headers = {};
  for (const line of lines.slice(start)) {
    const match = /^\s+([\w-]+):\s*(.+)$/.exec(line);
    if (!match) break;
    headers[match[1]] = match[2];
  }
  return headers;
}

export default defineConfig({
  base: "./", // works at the top of a domain and in a folder, as on GitHub Pages
  plugins: [publishEngine, offline],
  define: { __ENGINE_PATH__: JSON.stringify(`engine/${version}/${ENGINE}.js`) },
  build: { target: "es2022", assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  // The lazy opening book and advisor share chess code with the archive.
  // Keep that code outside the worker entry. Re-importing the entry under
  // a second module URL would replace self.onmessage and lose its service.
  worker: {
    format: "es",
    rolldownOptions: {
      output: {
        codeSplitting: { groups: [{ name: "archive", test: /[\\/]core[\\/]service\.js$/ }] },
      },
    },
  },
  preview: { headers: headersForEveryFile() },
  test: { include: ["test/**/*.test.js"], setupFiles: ["fake-indexeddb/auto"] },
});
