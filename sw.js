// オフライン対応。アプリや問題データを更新したら VERSION を変える
const VERSION = '2026-12-18-2';
const CACHE = 'a2-' + VERSION;
const SHELL = [
  './',
  'index.html',
  'css/style.css',
  'js/logic.js',
  'js/db.js',
  'js/app.js',
  'manifest.json',
  'data/questions.json',
  'data/output.json',
  'data/themes.json',
  'data/lexical.json',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL);
    // 問題の図表もすべて先に保存しておく
    try {
      const res = await cache.match('data/questions.json');
      const questions = await res.json();
      const images = [...new Set(questions.map(q => q.image).filter(Boolean))];
      await Promise.all(images.map(url => cache.add(url).catch(() => {})));
    } catch (e) { /* 図表の保存に失敗しても起動はできる */ }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('a2-') && k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/img/')) event.respondWith(cacheFirst(req));
  else event.respondWith(networkFirst(req));
});

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.type === 'basic') cache.put(req, res.clone());
  return res;
}

// 通信できればネットの最新版、できなければ（4秒待っても応答がなければ）保存済みの版
async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await Promise.race([
      fetch(req),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000)),
    ]);
    if (res.ok && res.type === 'basic') cache.put(req, res.clone());
    return res;
  } catch (e) {
    const hit = await cache.match(req, { ignoreSearch: true })
      || (req.mode === 'navigate' ? await cache.match('index.html') : undefined);
    if (hit) return hit;
    throw e;
  }
}
