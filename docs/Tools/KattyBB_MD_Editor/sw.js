/* KattyBB Markdown Editor - app shell only */
var CACHE_NAME = 'kattybb-shell-v1.16.7';

var SHELL = [
  './',
  './index.html',
  './manifest.json',
  './assets/Markdown.svg',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/icon-maskable-512.png',
  './css/themes/bloom-petal.css',
  './js/lib/marked.min.js',
  './js/lib/purify.min.js',
  './js/lib/turndown.js',
  './js/lib/turndown-plugin-gfm.js',
  './js/site-pet.js?v=1.16.7',
  './js/app.js?v=1.16.7',
  './js/ai-bridge.js?v=1.16.7',
  './js/ai-diff.js?v=1.16.7',
  './js/ai.js?v=1.16.7'
];

self.addEventListener('install', function(event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function(cache) {
      return cache.addAll(SHELL);
    })
  );
});

self.addEventListener('activate', function(event) {
  event.waitUntil(
    caches.keys().then(function(keys) {
      return Promise.all(keys.filter(function(key) {
        return key !== CACHE_NAME;
      }).map(function(key) {
        return caches.delete(key);
      }));
    })
  );
});

self.addEventListener('fetch', function(event) {
  var request = event.request;
  if (request.method !== 'GET') return;

  var url;
  try { url = new URL(request.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // 远程文档 / URL 转 Markdown 的响应不缓存（可能含用户不想落盘的内容）
  if (url.searchParams.has('file') || url.searchParams.has('url')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).then(function(response) {
        var copy = response.clone();
        caches.open(CACHE_NAME).then(function(cache) { cache.put('./index.html', copy); });
        return response;
      }).catch(function() {
        return caches.match('./index.html');
      })
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(function(cached) {
      if (cached) return cached;
      return fetch(request).then(function(response) {
        if (response && response.ok) {
          var copy = response.clone();
          caches.open(CACHE_NAME).then(function(cache) { cache.put(request, copy); });
        }
        return response;
      });
    })
  );
});
