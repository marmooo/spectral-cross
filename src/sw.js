/**
 * itch.io service worker for COOP / COEP response headers.
 * It is registered only by the itch.io build, not by the hosted site.
 */
const COOP = "same-origin";
const COEP = "credentialless";

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const response = await fetch(event.request);
    if (!response || response.type === "opaque" || response.status === 0) {
      return response;
    }
    const headers = new Headers(response.headers);
    headers.set("Cross-Origin-Opener-Policy", COOP);
    headers.set("Cross-Origin-Embedder-Policy", COEP);
    const body = [204, 205, 304].includes(response.status)
      ? null
      : response.body;
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  })());
});
