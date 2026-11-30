/* AI 회의방 — 서비스 워커: 홈 화면 앱용. 화면 파일만 저장하고, 늘 새 버전을 먼저 받는다(네트워크 우선).
   서버(API) 요청은 건드리지 않는다. */
const CACHE = "aim-v8";
const FILES = ["./", "index.html", "logic.js", "files.js", "meeting.js", "media.js", "rpc.js", "app.js", "regular.html", "regular-logic.js", "regular-app.js", "manifest.json", "icon-192.png", "icon-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  // 같은 주소(github.io)의 다른 앱 캐시는 건드리지 않음 — 이름이 aim-으로 시작하는 옛 회의방 캐시만 (M2 계획 (6)-12 13번)
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.indexOf("aim-") === 0 && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return; // API·외부 요청은 그대로
  e.respondWith(
    fetch(req, { cache: "no-cache" }).then(res => { // 브라우저 HTTP 캐시(Pages 10분)에 남은 옛 JS를 쓰지 않게 늘 새 버전 확인
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match("index.html")))
  );
});
