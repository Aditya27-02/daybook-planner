const CACHE = "daybook-shell-v1";
const SHELL = [
  "/",
  "/manifest.webmanifest",
  "/privacy.html",
  "/icons/daybook.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    fetch("/precache-manifest.json", { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("Precache manifest unavailable");
        return response.json();
      })
      .then((assets) => {
        if (
          !Array.isArray(assets) ||
          assets.some(
            (item) =>
              typeof item !== "string" ||
              !item.startsWith("/") ||
              item.startsWith("//"),
          )
        ) {
          throw new Error("Precache manifest invalid");
        }
        return caches
          .open(CACHE)
          .then((cache) => cache.addAll([...new Set([...SHELL, ...assets])]));
      }),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("daybook-shell-") && key !== CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") void self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (
    request.method !== "GET" ||
    new URL(request.url).origin !== self.location.origin
  ) {
    return;
  }
  if (request.mode === "navigate") {
    const key =
      new URL(request.url).pathname === "/privacy.html" ? "/privacy.html" : "/";
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(
              caches.open(CACHE).then((cache) => cache.put(key, copy)),
            );
          }
          return response;
        })
        .catch(
          async () =>
            (await caches.match(request)) ??
            (await caches.match(key)) ??
            (await caches.match("/")) ??
            Response.error(),
        ),
    );
    return;
  }
  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ??
        fetch(request).then((response) => {
          if (
            response.ok &&
            new URL(request.url).pathname.startsWith("/assets/")
          ) {
            const copy = response.clone();
            event.waitUntil(
              caches.open(CACHE).then((cache) => cache.put(request, copy)),
            );
          }
          return response;
        }),
    ),
  );
});
