/*!
 * coi-serviceworker (credentialless mode) — MIT License
 * Adapted from gzuidhof/coi-serviceworker to enable COOP/COEP on GitHub Pages
 * so SharedArrayBuffer / multi-threaded WASM works while keeping CORS fetches
 * (e.g. Hugging Face ONNX models) functional without CORP headers.
 */
if (typeof window === "undefined") {
  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

  self.addEventListener("fetch", (event) => {
    const req = event.request;
    if (req.cache === "only-if-cached" && req.mode !== "same-origin") {
      return;
    }
    // Only rewrite same-origin responses so cross-origin model downloads stream untouched!
    const url = new URL(req.url);
    if (url.origin !== self.location.origin) {
      return;
    }

    event.respondWith(
      fetch(req)
        .then((response) => {
          if (response.status === 0) return response;
          const headers = new Headers(response.headers);
          headers.set("Cross-Origin-Opener-Policy", "same-origin");
          headers.set("Cross-Origin-Embedder-Policy", "credentialless");
          headers.set("Cross-Origin-Resource-Policy", "same-origin");
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        })
        .catch((err) => {
          console.error("[coi-sw] fetch error:", err);
          return fetch(req);
        })
    );
  });
} else {
  (() => {
    if (window.crossOriginIsolated) return;
    if (!window.isSecureContext || !("serviceWorker" in navigator)) return;

    const reloadedKey = "kg_coi_reloaded";
    navigator.serviceWorker
      .register(new URL("./coi-serviceworker.js", window.location.href).href)
      .then((reg) => {
        if (reg.active && !navigator.serviceWorker.controller) {
          if (!sessionStorage.getItem(reloadedKey)) {
            sessionStorage.setItem(reloadedKey, "1");
            window.location.reload();
          }
          return;
        }
        reg.addEventListener("updatefound", () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener("statechange", () => {
            if (nw.state === "activated" && !window.crossOriginIsolated) {
              if (!sessionStorage.getItem(reloadedKey)) {
                sessionStorage.setItem(reloadedKey, "1");
                window.location.reload();
              }
            }
          });
        });
      })
      .catch(() => {
        // Fallback an toàn: app vẫn chạy mượt với WebGPU hoặc WASM 1 luồng
      });
  })();
}
