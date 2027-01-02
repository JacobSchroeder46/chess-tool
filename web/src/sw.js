// The service worker: keeps a copy of the site, so that it opens without a connection.
// The build fills in the version and the files. See the offline plugin in vite.config.js.
//
// Online the page itself always comes from the network, so nobody is kept on an old
// version. A new worker waits until the old pages are closed: until then their files
// stay, and a page never mixes with the files of another version.

const VERSION = __VERSION__, FILES = __FILES__;
const PREFIX = "chess-archive-site-", CACHE = PREFIX + VERSION;
const PAGE = new URL("./", self.registration.scope).href;
const PATIENCE = 4000; // milliseconds for a slow connection before the copy is used

self.addEventListener("install", (event) => event.waitUntil(caches.open(CACHE).then((cache) =>
  cache.addAll([PAGE, ...FILES].map((name) => new Request(new URL(name, PAGE), { cache: name === PAGE || !/^(assets|engine)\//.test(name) ? "reload" : "default" }))))));

self.addEventListener("activate", (event) => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
  await self.clients.claim();
})()));

// These files are the same for everyone, whatever a server says they vary by.
const copy = async (request) => (await caches.open(CACHE)).match(request, { ignoreVary: true });

async function page(request) {
  const saved = () => copy(PAGE);
  // A link shared to the app comes as a query. Only the page needs to see it, not the server.
  const network = fetch(new URL(request.url).search ? PAGE : request);
  network.catch(() => {}); // it may fail after the copy was used
  try {
    const first = await Promise.race([network, new Promise((resolve) => { setTimeout(resolve, PATIENCE); })]);
    if (first && first.status < 500) return first;
  } catch { /* offline */ }
  return await saved() ?? network;
}

self.addEventListener("fetch", (event) => {
  const { request } = event, url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return; // the chess sites are asked directly
  if (request.mode === "navigate") {
    if (url.origin + url.pathname === PAGE || url.pathname.endsWith("/index.html")) event.respondWith(page(request));
    return;
  }
  event.respondWith(copy(request).then((saved) => saved ?? fetch(request)));
});
