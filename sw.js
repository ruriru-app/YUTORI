const CACHE_NAME="yutori-v0.3.57";
const APP_SHELL=[
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./assets/yutori-logo.svg",
  "./assets/yutori-app-icon.svg",
  "./assets/yutori-symbol.svg",
  "./assets/yutori-192.png",
  "./assets/yutori-512.png",
  "./assets/settings.svg",
  "./assets/backup.svg",
  "./assets/test-mark-name-header.svg",
  "./assets/grade-circle-hand.svg",
  "./assets/grade-cross-hand.svg",
  "./assets/grade-triangle-hand.svg",
  "./assets/fonts/ruriru/RuRiRuFontv2.ttf",
  "./assets/pdfjs/pdf.min.js",
  "./assets/pdfjs/pdf.worker.min.js",
  "./assets/yutori-sheet-geometry.js",
  "./assets/yutori-score-distribution.js",
  "./assets/yutori-academic-years.js",
  "./assets/yutori-assessment-context.js",
  "./assets/yutori-class-identity.js",
  "./assets/yutori-grading-lifecycle.js",
  "./assets/yutori-results-export.js",
  "./assets/yutori-grading-catalog.js",
  "./assets/yutori-grading-entry.css",
  "./assets/yutori-backup-archive.js",
  "./assets/yutori-backup-storage.js",
  "./assets/yutori-backup.js",
  // The new HTML can already be served while a v56 cache-first worker controls the tab.
  "./assets/yutori-grading-entry.css?v=57",
  "./assets/yutori-backup-storage.js?v=57",
  "./assets/yutori-backup.js?v=57"
];

self.addEventListener("install",event=>{
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache=>cache.addAll(APP_SHELL))
      .then(()=>self.skipWaiting())
  );
});

self.addEventListener("activate",event=>{
  event.waitUntil(
    caches.keys()
      .then(keys=>Promise.all(keys.filter(key=>key.startsWith("yutori-v")&&key!==CACHE_NAME).map(key=>caches.delete(key))))
      .then(()=>self.clients.claim())
  );
});

self.addEventListener("fetch",event=>{
  const request=event.request;
  if(request.method!=="GET")return;
  const url=new URL(request.url);
  if(url.origin!==self.location.origin)return;
  if(request.mode==="navigate"){
    event.respondWith(
      fetch(request)
        .then(response=>{
          const copy=response.clone();
          caches.open(CACHE_NAME).then(cache=>cache.put("./index.html",copy));
          return response;
        })
        .catch(()=>caches.match("./index.html"))
    );
    return;
  }
  event.respondWith(
    caches.match(request).then(cached=>cached||fetch(request).then(response=>{
      const copy=response.clone();
      caches.open(CACHE_NAME).then(cache=>cache.put(request,copy));
      return response;
    }))
  );
});
