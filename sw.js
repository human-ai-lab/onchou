const CACHE_VERSION = 'onchou-v69';

// The whole app shell plus data/words.json are precached -- unlike jed/
// kotoba (which have large on-demand data/ trees), onchou's entire dataset
// is one small flat JSON file, so there's no reason not to precache it.
const CORE_ASSETS = [
  '.',
  'index.html',
  'tutorial/',
  'tutorial/index.html',
  'speaking-sentence/',
  'speaking-sentence/index.html',
  'speaking-word/',
  'speaking-word/index.html',
  'style.css',
  'manifest.json',
  'icon.svg',
  'js/pitch-diagram.js',
  'js/reference-audio.js',
  'js/coach.js',
  'js/static-refs.js',
  'js/sentence-refs.js',
  'js/speaking-sentence.js',
  'js/speaking-word.js',
  'js/live-pitch.js',
  'js/pcm-tap-worklet.js',
  'js/karaoke.js',
  'js/pitch-detect.js',
  'js/mora-segment.js',
  'js/pitch-contour.js',
  'js/settings.js',
  'js/word-select.js',
  'js/app.js',
  'data/words.json',
  'data/sentences/manifest.json',
];

// Both fetches below skip the browser's HTTP cache. Without that, a file the
// browser still holds as "fresh" -- by its own heuristic, from how long ago
// the file last changed, when the server sends no Cache-Control (python -m
// http.server) or within GitHub Pages' max-age -- was copied into the new
// cache as it was: a new js/app.js beside an old js/static-refs.js, failing
// with "StaticRefs.wordOnly is not a function". 'reload' fetches every file
// anew on install; 'no-cache' revalidates with the server (a cheap 304 when
// unchanged).
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) =>
      cache.addAll(CORE_ASSETS.map((url) => new Request(url, { cache: 'reload' })))
    )
  );
  self.skipWaiting();
});

// Up to v61 the pitch tracker was this file, fetched on a page's first take.
// It is no longer on the server, but a page opened from the v61 cache is still
// running when this worker takes over and deletes that cache; without the file
// it would silently score with a weaker estimator until reloaded. So a copy
// the device already has is carried over. New pages never ask for it, and it
// is never downloaded. Remove this, with LivePitch.load, once v61 is out of use.
const LEGACY_TRACKER = 'third-party/aubiojs/aubio.js';

async function keepLegacyTracker() {
  const copy = await caches.match(LEGACY_TRACKER);
  if (copy) await (await caches.open(CACHE_VERSION)).put(LEGACY_TRACKER, copy);
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    // A failed copy must not stop the old caches from being cleared.
    keepLegacyTracker().catch(() => {}).then(() => caches.keys()).then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key)))
    )
  );
  self.clients.claim();
});

// Before v66 a clip had no speed in its name. A page opened from that cache is
// still running when this worker takes over; this gives it the 1.0x clip.
function currentClipUrl(url) {
  return url.replace(/(\/data\/(?:refs|sentences)\/audio\/[fm]\/[^/_]+)\.mp3$/, '$1_1.0.mp3');
}

// Stale-while-revalidate for every same-origin GET -- keeps CORE_ASSETS
// fresh after the first load and opportunistically covers anything else
// same-origin without needing to list it explicitly above.
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept requests for the SW script itself -- otherwise a
  // page-level `fetch('/sw.js')`, including one the registration/update
  // flow could make indirectly, would be answered out of this same cache
  // instead of hitting the network, defeating the browser's own
  // update-detection.
  if (url.pathname.endsWith('/sw.js')) return;

  // The coach API is same-origin when the app is served from its own
  // container (the Hugging Face Space), which would otherwise drop it
  // straight into the stale-while-revalidate branch below. That is wrong for
  // every endpoint under it: a cached `/api/health` would keep reporting the
  // engine as ready long after it died, and a cached `/api/warm` would
  // report a sleeping Space as awake. Reference audio is deliberately left
  // to the HTTP cache (it sends its own Cache-Control) rather than being
  // duplicated into the app-shell cache, which exists to make the app work
  // offline -- and offline is exactly when the coach is unavailable anyway.
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return;

  const clip = currentClipUrl(event.request.url);
  if (clip !== event.request.url) {
    event.respondWith(fetch(clip));
    return;
  }

  // A navigation whose response is an HTTP redirect (e.g. `/tutorial` ->
  // `/tutorial/`, which every static host emits for a directory URL without
  // its trailing slash) cannot be handed back through respondWith(): the
  // browser rejects a redirected response for a navigate-mode request and
  // fails the load outright (ERR_FAILED). Re-issue it as a synthesized
  // redirect so the browser performs the hop itself and re-requests the
  // canonical URL, which this handler then serves normally.
  if (event.request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cached = await caches.match(event.request);
        if (cached) return cached;
        try {
          const response = await fetch(event.request);
          if (response.redirected) return Response.redirect(response.url, 302);
          if (response.ok) {
            const cache = await caches.open(CACHE_VERSION);
            cache.put(event.request, response.clone());
          }
          return response;
        } catch (err) {
          return (await caches.match('index.html')) || Response.error();
        }
      })()
    );
    return;
  }

  event.respondWith(
    caches.open(CACHE_VERSION).then(async (cache) => {
      const cached = await cache.match(event.request);
      const network = fetch(event.request, { cache: 'no-cache' })
        .then((response) => {
          if (response.ok) cache.put(event.request, response.clone());
          return response;
        })
        .catch(() => null);
      // Keep the revalidation fetch (and its cache.put) alive even after we
      // hand back `cached` below -- without waitUntil() here, the browser is
      // free to terminate this worker as soon as the respondWith() promise
      // settles, and the network half of stale-while-revalidate may never
      // finish. Also fall back to a synthesized network-error Response
      // instead of `undefined` when there's neither a cached entry nor a
      // successful fetch (fully offline, resource never fetched before) --
      // resolving respondWith() with undefined throws instead of failing
      // the request cleanly.
      event.waitUntil(network);
      return cached || (await network) || Response.error();
    })
  );
});
