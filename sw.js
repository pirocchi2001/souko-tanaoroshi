// sw.js — オフラインで起動するための Service Worker
//
// ・アプリ本体と同梱ライブラリ（lib/）を丸ごとキャッシュ（キャッシュ優先）
// ・Firestore など通信APIは素通し（キャッシュしない）
// ・新しい版は「作業の区切り」で画面側から適用する（作業途中に勝手に切り替えない）

const VERSION = 'v1.7.2'; // 公開のたびに変える
const CACHE = 'tanaoroshi-' + VERSION;

const APP_FILES = [
  './',
  './index.html',
  './manifest.json',
  './app.js',
  './db.js',
  './work.js',
  './master.js',
  './outbox.js',
  './crypto.js',
  './firebase-config.js',
  './guard.js',
  './jan.js',
  './ean13.js',
  './pdf-layout.js',
  './scanner.js',
  './feedback.js',
  './import.js',
  './master-sync.js',
  './clock.js',
  './setup-qr.js',
  './lib/barcode-detector.js',
  './lib/zxing_reader.wasm',
  './lib/firebase.js',
  './lib/jspdf.umd.min.js',
  './lib/xlsx.full.min.js',
  './icon-192.png',
  './icon-512.png',
];

// 外部ライブラリ（Firebase SDK・jsPDF・SheetJS）は lib/ に同梱したので、外部CDNからは何も取らない

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // 1つでも失敗したらインストール失敗 → 旧版が動き続ける（中途半端なキャッシュを作らない）
    await cache.addAll(APP_FILES);
  })());
  // skipWaiting はしない（画面側の指示を待つ）
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('tanaoroshi-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

// 画面側から「今なら更新してよい」と言われたら切り替える
self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
  if (event.data === 'GET_VERSION') event.source.postMessage({ type: 'VERSION', version: VERSION });
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // 通信API（Firestore・認証など）は触らない
  if (url.hostname.endsWith('googleapis.com')) return;

  // 画面遷移：アプリ本体（./ と index.html）だけキャッシュから返す
  // それ以外（母艦 mother.html など）は横取りしない
  if (req.mode === 'navigate') {
    const scopePath = new URL(self.registration.scope).pathname;
    const isApp = url.origin === location.origin && (url.pathname === scopePath || url.pathname === scopePath + 'index.html');
    if (!isApp) return;
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match('./index.html')) || fetch(req);
    })());
    return;
  }

  // それ以外はキャッシュ優先
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: url.origin === location.origin });
    if (hit) return hit;
    return fetch(req);
  })());
});
