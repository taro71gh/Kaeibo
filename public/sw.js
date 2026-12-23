// オフラインでも起動できるようにアプリ本体をキャッシュする
//
// 方針：版ごとに全ファイルをまとめてキャッシュし、そろってから切り替える。
// ファイルを1つずつ更新すると、新しい画面＋古いプログラムのように版が混ざって
// 正しく動かないことがあるため。
//
// BUILD は公開時に GitHub Actions がコミットIDに置き換える（.github/workflows/pages.yml）。
// この値が変わるとブラウザが新しい版として取り込み、次に開いたときから新しい版になる。
const BUILD = '__BUILD__';
const DEV = BUILD === '__' + 'BUILD__'; // 置き換えられていない＝PCでの動作確認中
const CACHE = `kakeibo-${BUILD}`;
const ASSETS = [
  './',
  './index.html',
  './app.js',
  './style.css',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  if (DEV) { self.skipWaiting(); return; }
  // ブラウザのHTTPキャッシュを通さず、全ファイルを取得できたときだけ新しい版として完了する
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  // 古い版のキャッシュを消す（全ファイルがそろった新しい版だけを残す）
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (DEV || req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // 同じ版のキャッシュからだけ返すので、画面とプログラムの版が混ざらない
    const hit = await cache.match(req.mode === 'navigate' ? './index.html' : req, { ignoreSearch: true });
    if (hit) return hit;
    try {
      return await fetch(req);
    } catch {
      return (await cache.match('./index.html')) || Response.error();
    }
  })());
});
