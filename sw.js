// Pensa's offline helper (a "service worker"). The browser keeps this file and
// runs it between the app and the internet:
//   - Online, you always get the newest app and course lists.
//   - Offline (or when nothing answers for a few seconds) you get the copy
//     kept on this device.
//   - Lesson files and recordings are kept only for lessons you save with the
//     button on the home screen (js/offline.js puts them in SAVED).
// Every address is relative to where this file lives, so Pensa also works from
// a subfolder. It never touches settings or progress (localStorage).

// Everything the app needs to open. Add new app files here:
// a file missing from this list won't work offline.
const APP_FILES = [
  './',
  'manifest.webmanifest',
  'css/app.css',
  'js/config.js',
  'js/content.js',
  'js/dom.js',
  'js/engine.js',
  'js/hash.js',
  'js/main.js',
  'js/offline.js',
  'js/speech.js',
  'js/storage.js',
  'js/views/home.js',
  'js/views/player.js',
  'js/views/settings.js',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
];

const APP_PREFIX = 'pensa-app-';   // + the version's fingerprint
const LISTS = 'pensa-lists-v1';    // courses.json, course.json, audio/manifest.json
const SAVED = 'pensa-saved-v1';    // saved lessons (same name in js/offline.js)
const SLOW_MS = 4000;              // no answer after this long counts as offline

const ROOT = new URL('./', self.location.href).href;
const APP_URLS = APP_FILES.map((file) => new URL(file, ROOT).href);
const APP_SET = new Set(APP_URLS);
const DONE_MARK = new URL('app-copy-complete', ROOT).href;

// ---------- Starting up ----------

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(refreshApp());
});

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// The app asks for this when it opens or comes back to the front.
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'refresh') return;
  const port = event.ports[0];
  event.waitUntil(refreshApp().then(
    (version) => port?.postMessage({ version }),
    () => port?.postMessage({ version: null }), // offline: nothing to compare
  ));
});

// ---------- The app's own files ----------

// Fetches every app file and, if anything changed, replaces the offline copy as
// one complete set, so old and new files never mix. Returns the version.
let refreshing = null;
function refreshApp() {
  if (!refreshing) refreshing = doRefresh().finally(() => { refreshing = null; });
  return refreshing;
}

async function doRefresh() {
  const files = await Promise.all(APP_URLS.map(async (url) => {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok || res.redirected) throw new Error(`Could not load ${url}`);
    return { url, type: res.headers.get('Content-Type') || '', body: await res.arrayBuffer() };
  }));
  const version = await versionOf(files);
  const name = APP_PREFIX + version;
  if (await currentApp() !== name) {
    const cache = await caches.open(name);
    await Promise.all(files.map(({ url, type, body }) =>
      cache.put(url, new Response(body, { headers: { 'Content-Type': type } }))));
    await cache.put(DONE_MARK, new Response(String(Date.now())));
  }
  for (const old of await caches.keys()) {
    if (old.startsWith(APP_PREFIX) && old !== name) await caches.delete(old);
  }
  return version;
}

async function versionOf(files) {
  const parts = await Promise.all(files.map((f) => crypto.subtle.digest('SHA-256', f.body)));
  const all = await crypto.subtle.digest('SHA-256', await new Blob(parts).arrayBuffer());
  return [...new Uint8Array(all)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// The newest complete copy, or null.
async function currentApp() {
  let best = null;
  let bestTime = -1;
  for (const name of await caches.keys()) {
    if (!name.startsWith(APP_PREFIX)) continue;
    const mark = await (await caches.open(name)).match(DONE_MARK);
    const time = mark ? Number(await mark.text()) : -1;
    if (time > bestTime) { best = name; bestTime = time; }
  }
  return best;
}

async function appCopy(url) {
  const name = await currentApp();
  const res = name && await (await caches.open(name)).match(url);
  if (!res) return null;
  if (url !== ROOT) return res;
  // Tell the page which copy it came from, so it knows when to refresh itself.
  const html = (await res.text()).replace('<html ', `<html data-copy="${name.slice(APP_PREFIX.length)}" `);
  return new Response(html, { headers: res.headers });
}

const usingCopy = new Set(); // pages opened from the offline copy: keep them on it

async function serveApp(url, pageId) {
  if (usingCopy.has(pageId)) {
    const copy = await appCopy(url);
    if (copy) return copy;
  }
  const network = fetch(url, { cache: 'no-cache' });
  try {
    const res = await inTime(network);
    if (res.status < 500) return res;
  } catch { /* offline or too slow */ }
  const copy = await appCopy(url);
  if (!copy) return network;
  if (pageId) usingCopy.add(pageId);
  return copy;
}

// ---------- Course lists and lesson files ----------

async function serveJSON(url, cacheName, keepAll) {
  const network = fetch(url, { cache: 'no-cache' }).then(async (res) => {
    const isJSON = (res.headers.get('Content-Type') || '').includes('json');
    if (res.status >= 500 || (res.ok && (!isJSON || res.redirected))) throw new Error('Not the real file');
    return res;
  });
  try {
    const res = await inTime(network);
    if (!res.ok) return res;
    const body = await res.blob(); // read it all: the connection can still drop here
    const headers = { 'Content-Type': res.headers.get('Content-Type') };
    try {
      const cache = await caches.open(cacheName);
      if (keepAll || await cache.match(url)) await cache.put(url, new Response(body, { headers }));
    } catch { /* storage full: the lesson still works online */ }
    return new Response(body, { headers });
  } catch { /* offline or too slow */ }
  const copy = await (await caches.open(cacheName)).match(url);
  if (!copy) return network;
  const headers = new Headers(copy.headers);
  headers.set('X-Pensa-Copy', '1');
  return new Response(await copy.blob(), { headers });
}

// ---------- Recordings ----------

async function serveAudio(request) {
  const saved = await (await caches.open(SAVED)).match(request.url);
  if (!saved) return fetch(request);
  return withRange(await saved.blob(), request.headers.get('Range'), saved.headers.get('Content-Type'));
}

// Safari asks for audio in pieces ("bytes=0-1" first, then the rest) and won't
// play it unless the answer is exactly that piece.
function withRange(blob, range, type) {
  const size = blob.size;
  const headers = { 'Content-Type': type || 'audio/mpeg', 'Accept-Ranges': 'bytes' };
  const m = /^bytes=(\d*)-(\d*)$/.exec((range || '').trim());
  if (!m || (m[1] === '' && m[2] === '')) {
    return new Response(blob, { headers: { ...headers, 'Content-Length': String(size) } });
  }
  const start = m[1] === '' ? Math.max(0, size - Number(m[2])) : Number(m[1]);
  const end = m[1] === '' || m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
  }
  return new Response(blob.slice(start, end + 1, headers['Content-Type']), {
    status: 206,
    headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) },
  });
}

// ---------- Choosing ----------

// Waits a few seconds for an answer. Once one was too slow, the next requests
// use their copies straight away for a while, instead of each waiting in turn.
let slowUntil = 0;
function inTime(promise) {
  promise.catch(() => {}); // it may fail later, after we've stopped waiting
  return new Promise((resolve, reject) => {
    promise.then(resolve, reject);
    const wait = Date.now() < slowUntil ? 0 : SLOW_MS;
    const timer = setTimeout(() => {
      if (wait) slowUntil = Date.now() + 15000;
      reject(new Error('Too slow'));
    }, wait);
    promise.then(() => clearTimeout(timer), () => clearTimeout(timer));
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(ROOT)) return;
  const url = new URL(request.url);
  const path = url.href.slice(ROOT.length).replace(/[?#].*$/, '');

  if (request.mode === 'navigate') {
    if (path === '' || path === 'index.html') event.respondWith(serveApp(ROOT, event.resultingClientId));
    return;
  }
  if (/^content\/.+\/audio\/[^/]+\.(mp3|m4a|wav)$/.test(path)) {
    event.respondWith(serveAudio(request));
  } else if (/^content\/(courses|[^/]+\/course|[^/]+\/audio\/manifest)\.json$/.test(path)) {
    event.respondWith(serveJSON(ROOT + path, LISTS, true));
  } else if (/^content\/.+\.json$/.test(path)) {
    event.respondWith(serveJSON(ROOT + path, SAVED, false));
  } else if (APP_SET.has(ROOT + path)) {
    event.respondWith(serveApp(ROOT + path, event.clientId));
  }
});
