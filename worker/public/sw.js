// 只快取外殼檔案，讓沒訊號時也能打開並把帳先記在手機裡。
// 一律先走網路，失敗才用快取；/api、/login 完全不經手。
const CACHE = "dcash-shell-v10";
const SHELL = ["/", "/app.js", "/i18n.js", "/style.css", "/manifest.webmanifest", "/icon.svg"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || !SHELL.includes(url.pathname)) return;
  e.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      try {
        const res = await fetch(e.request);
        if (res.ok && res.type === "basic") {
          cache.put(url.pathname, res.clone());
          return res;
        }
        // 登入過期時 Access 會回轉址：導覽請求照原樣交給瀏覽器去登入，其餘用快取頂著
        if (e.request.mode === "navigate") return res;
        return (await cache.match(url.pathname)) || res;
      } catch (err) {
        const cached = await cache.match(url.pathname);
        if (cached) return cached;
        throw err;
      }
    })(),
  );
});
